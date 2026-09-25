/**
 * 分块上传（大文件 ≥ 5MB）。
 *
 * 流程：
 *   1. `upload_prepare`  提交元数据与哈希，拿到 `upload_id` / `block_size` / 分片预签名 URL
 *   2. 逐片 PUT 到 COS 预签名地址
 *   3. 逐片调用 `upload_part_finish` 确认
 *   4. 调用上传完成接口拿到 `file_info`
 *
 * 全部在单次调用内完成，不依赖后台进程；并发度受平台返回的 `concurrency` 约束。
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as https from "node:https";
import * as http from "node:http";
import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { uploadCompletePath, uploadPartFinishPath, uploadPreparePath } from "../core/routes.js";
import { UPLOAD_RETRY_POLICY, withRetry } from "../core/retry.js";
import { MediaFileType } from "../types.js";
import type {
  UploadMediaResponse,
  UploadPart,
  UploadPrepareHashes,
  UploadPrepareResponse,
  UploadScope,
} from "../types.js";
import { UploadDailyLimitExceededError } from "../errors.js";
import { formatFileSize, sleep } from "../utils/format.js";
import { sanitizeFileName } from "../utils/file.js";
import { UploadCache } from "../utils/upload-cache.js";
import type { Logger } from "../types.js";
import { ApiError } from "../errors.js";

/** 平台在额度耗尽时返回的业务码。 */
const UPLOAD_PREPARE_FALLBACK_CODE = 40093002;

const MD5_10M_SIZE = 10_002_432;
const MAX_CONCURRENT_PARTS = 10;
const PART_UPLOAD_TIMEOUT_MS = 300_000;
const PART_UPLOAD_MAX_RETRIES = 2;

/** 上传源。 */
export type ChunkedSource =
  | { kind: "localPath"; path: string; size: number }
  | { kind: "buffer"; buffer: Buffer };

export interface ChunkedUploadOptions {
  scope: UploadScope;
  targetId: string;
  fileType: MediaFileType;
  source: ChunkedSource;
  fileName?: string;
  onProgress?: (progress: {
    completedParts: number;
    totalParts: number;
    uploadedBytes: number;
    totalBytes: number;
  }) => void;
}

interface ResolvedInput {
  kind: "localPath" | "buffer";
  size: number;
  fileName: string;
  path?: string;
  buffer?: Buffer;
}

/** 分块上传接口。 */
export class ChunkedMediaApi {
  private readonly client: ApiClient;
  private readonly tokenManager: TokenManager;
  private readonly logger?: Logger;
  private readonly cache?: UploadCache;

  constructor(client: ApiClient, tokenManager: TokenManager, config: { logger?: Logger; uploadCache?: UploadCache } = {}) {
    this.client = client;
    this.tokenManager = tokenManager;
    this.logger = config.logger;
    this.cache = config.uploadCache;
  }

  /** 执行完整的分块上传。 */
  async upload(options: ChunkedUploadOptions): Promise<UploadMediaResponse> {
    const input = this.resolveInput(options);
    const prefix = "[ska-bot:chunked]";

    this.logger?.info?.(
      `${prefix} 开始上传 file=${input.fileName} size=${formatFileSize(input.size)} type=${MediaFileType[options.fileType]}`,
    );

    const hashes = await this.computeHashes(input);
    this.logger?.debug?.(`${prefix} md5=${hashes.md5} sha1=${hashes.sha1} md5_10m=${hashes.md5_10m}`);

    const cached = this.cache?.get(hashes.md5, options.scope, options.targetId, options.fileType);
    if (cached) {
      this.logger?.info?.(`${prefix} 缓存命中，跳过上传`);
      return { file_uuid: "", file_info: cached, ttl: 0 };
    }

    const prepare = await this.callPrepare(options, input.fileName, input.size, hashes);
    const { upload_id, parts, block_size } = prepare;
    const concurrency = Math.min(
      Math.max(prepare.concurrency ?? 1, 1),
      MAX_CONCURRENT_PARTS,
    );

    this.logger?.info?.(
      `${prefix} 已初始化 upload_id=${upload_id} block=${formatFileSize(block_size)} parts=${parts.length} 并发=${concurrency}`,
    );

    let completedParts = 0;
    let uploadedBytes = 0;

    const uploadPart = async (part: UploadPart): Promise<void> => {
      const offset = (part.index - 1) * block_size;
      const length = Math.min(block_size, input.size - offset);
      const chunk = await this.readPart(input, offset, length);
      const md5Hex = crypto.createHash("md5").update(chunk).digest("hex");

      await this.putToPresignedUrl(part.presigned_url, chunk, part.index, parts.length);

      await withRetry(
        async () => {
          const token = await this.tokenManager.getAccessToken();
          return this.client.request(
            token,
            "POST",
            uploadPartFinishPath(options.scope, options.targetId),
            {
              upload_id,
              part_index: part.index,
              block_size: length,
              md5: md5Hex,
            },
            { uploadRequest: true },
          );
        },
        UPLOAD_RETRY_POLICY,
        this.logger,
      );

      completedParts += 1;
      uploadedBytes += length;
      this.logger?.debug?.(`${prefix} 分片 ${part.index}/${parts.length} 完成`);
      options.onProgress?.({
        completedParts,
        totalParts: parts.length,
        uploadedBytes,
        totalBytes: input.size,
      });
    };

    await this.runBatched(parts.map((part) => () => uploadPart(part)), concurrency);

    const result = await withRetry(
      async () => {
        const token = await this.tokenManager.getAccessToken();
        return this.client.request<UploadMediaResponse>(
          token,
          "POST",
          uploadCompletePath(options.scope, options.targetId),
          { upload_id },
          { uploadRequest: true },
        );
      },
      UPLOAD_RETRY_POLICY,
      this.logger,
    );

    this.logger?.info?.(`${prefix} 上传完成 file_uuid=${result.file_uuid}`);

    if (result.file_info && result.ttl > 0 && this.cache) {
      this.cache.set(hashes.md5, options.scope, options.targetId, options.fileType, result.file_info, result.file_uuid, result.ttl);
    }

    return result;
  }

  private resolveInput(options: ChunkedUploadOptions): ResolvedInput {
    if (options.source.kind === "buffer") {
      return {
        kind: "buffer",
        size: options.source.buffer.length,
        fileName: options.fileName ?? "file",
        buffer: options.source.buffer,
      };
    }
    const inferred = options.source.path.split(/[/\\]/).pop() ?? "file";
    return {
      kind: "localPath",
      size: options.source.size,
      fileName: options.fileName ?? inferred,
      path: options.source.path,
    };
  }

  private async callPrepare(
    options: ChunkedUploadOptions,
    fileName: string,
    fileSize: number,
    hashes: UploadPrepareHashes,
  ): Promise<UploadPrepareResponse> {
    const token = await this.tokenManager.getAccessToken();
    const name = options.fileType === MediaFileType.FILE ? sanitizeFileName(fileName) : fileName;

    try {
      return await this.client.request<UploadPrepareResponse>(
        token,
        "POST",
        uploadPreparePath(options.scope, options.targetId),
        {
          file_type: options.fileType,
          file_name: name,
          file_size: fileSize,
          md5: hashes.md5,
          sha1: hashes.sha1,
          md5_10m: hashes.md5_10m,
        },
        { uploadRequest: true },
      );
    } catch (error) {
      if (error instanceof ApiError && error.bizCode === UPLOAD_PREPARE_FALLBACK_CODE) {
        throw new UploadDailyLimitExceededError(fileSize, error.message);
      }
      throw error;
    }
  }

  private async readPart(input: ResolvedInput, offset: number, length: number): Promise<Buffer> {
    if (input.kind === "buffer" && input.buffer) {
      return input.buffer.subarray(offset, offset + length);
    }
    const handle = await fs.promises.open(input.path!, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return bytesRead < length ? buffer.subarray(0, bytesRead) : buffer;
    } finally {
      await handle.close();
    }
  }

  private async computeHashes(input: ResolvedInput): Promise<UploadPrepareHashes> {
    if (input.kind === "buffer" && input.buffer) {
      const buffer = input.buffer;
      const md5 = crypto.createHash("md5").update(buffer).digest("hex");
      const sha1 = crypto.createHash("sha1").update(buffer).digest("hex");
      const md5_10m =
        buffer.length > MD5_10M_SIZE
          ? crypto.createHash("md5").update(buffer.subarray(0, MD5_10M_SIZE)).digest("hex")
          : md5;
      return { md5, sha1, md5_10m };
    }

    return new Promise((resolve, reject) => {
      const md5 = crypto.createHash("md5");
      const sha1 = crypto.createHash("sha1");
      const md5_10m = crypto.createHash("md5");
      const needs10m = input.size > MD5_10M_SIZE;
      let consumed = 0;

      const stream = fs.createReadStream(input.path!);
      stream.on("data", (chunk) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        md5.update(buffer);
        sha1.update(buffer);
        if (needs10m && consumed < MD5_10M_SIZE) {
          const remaining = MD5_10M_SIZE - consumed;
          md5_10m.update(remaining >= buffer.length ? buffer : buffer.subarray(0, remaining));
        }
        consumed += buffer.length;
      });
      stream.on("end", () => {
        const md5Hex = md5.digest("hex");
        resolve({
          md5: md5Hex,
          sha1: sha1.digest("hex"),
          md5_10m: needs10m ? md5_10m.digest("hex") : md5Hex,
        });
      });
      stream.on("error", reject);
    });
  }

  /** PUT 分片到预签名地址（带重试）。 */
  private async putToPresignedUrl(
    url: string,
    data: Buffer,
    partIndex: number,
    totalParts: number,
  ): Promise<void> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= PART_UPLOAD_MAX_RETRIES; attempt++) {
      try {
        await this.httpPut(url, data);
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < PART_UPLOAD_MAX_RETRIES) {
          const delay = 1000 * 2 ** attempt;
          this.logger?.warn?.(
            `[ska-bot:chunked] 分片 ${partIndex}/${totalParts} 上传失败（${lastError.message.slice(0, 120)}），${delay}ms 后重试`,
          );
          await sleep(delay);
        }
      }
    }

    throw lastError ?? new Error(`分片 ${partIndex}/${totalParts} 上传失败`);
  }

  private httpPut(url: string, data: Buffer): Promise<void> {
    return new Promise((resolve, reject) => {
      const parsed = new URL(url);
      const transport = parsed.protocol === "https:" ? https : http;

      const req = transport.request(
        parsed,
        {
          method: "PUT",
          headers: { "Content-Length": String(data.length) },
          timeout: PART_UPLOAD_TIMEOUT_MS,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
              resolve();
            } else {
              reject(
                new Error(
                  `COS PUT 失败: ${res.statusCode} ${Buffer.concat(chunks).toString().slice(0, 120)}`,
                ),
              );
            }
          });
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error(`分片上传超时（${PART_UPLOAD_TIMEOUT_MS}ms）`));
      });
      req.on("error", reject);
      req.end(data);
    });
  }

  private async runBatched(
    tasks: Array<() => Promise<void>>,
    concurrency: number,
  ): Promise<void> {
    for (let i = 0; i < tasks.length; i += concurrency) {
      const batch = tasks.slice(i, i + concurrency);
      await Promise.all(batch.map((task) => task()));
    }
  }
}
