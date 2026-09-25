/**
 * 富媒体上传（小文件路径：base64 / URL / Buffer / 本地路径）。
 *
 * 大文件请使用 `ChunkedMediaApi`（由 Bot 自动路由）。
 */

import * as fs from "node:fs";
import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { mediaUploadPath } from "../core/routes.js";
import { UPLOAD_RETRY_POLICY, withRetry } from "../core/retry.js";
import { MediaFileType } from "../types.js";
import type { UploadMediaResponse, UploadScope } from "../types.js";
import { getMaxUploadSize, isBase64Source, decodeBase64Source, sanitizeFileName } from "../utils/file.js";
import { md5 } from "../utils/crypto.js";
import { formatFileSize } from "../utils/format.js";
import { UploadCache } from "../utils/upload-cache.js";
import type { Logger } from "../types.js";

/** 上传源：四选一。 */
export interface UploadSource {
  /** http(s) 链接，由平台转存。 */
  url?: string;
  /** base64 数据（含 `base64://` 与 `data:` 协议）。 */
  fileData?: string;
  /** 原始二进制。 */
  buffer?: Buffer;
  /** 本地文件路径。 */
  localPath?: string;
}

export interface UploadOptions extends UploadSource {
  /** 文件名（仅 file 类型需要）。 */
  fileName?: string;
  /** 是否让平台直接发送消息，默认 false（返回 file_info 由调用方发送）。 */
  srvSendMsg?: boolean;
  /** 目标用户 / 群 openid。 */
  targetId?: string;
  targetType?: UploadScope;
  /** 上传进度（0~1）。 */
  onProgress?: (uploaded: number, total: number) => void;
}

export interface MediaApiConfig {
  logger?: Logger;
  uploadCache?: UploadCache;
}

/** 小文件上传接口。 */
export class MediaApi {
  private readonly client: ApiClient;
  private readonly tokenManager: TokenManager;
  private readonly logger?: Logger;
  private readonly cache?: UploadCache;

  constructor(client: ApiClient, tokenManager: TokenManager, config: MediaApiConfig = {}) {
    this.client = client;
    this.tokenManager = tokenManager;
    this.logger = config.logger;
    this.cache = config.uploadCache;
  }

  /**
   * 上传媒体并返回 `file_info`。
   *
   * @param fileType 媒体类型
   * @param source 上传源
   */
  async uploadMedia(fileType: MediaFileType, source: UploadSource & { fileName?: string }): Promise<UploadMediaResponse> {
    const targetId = (source as UploadOptions).targetId;
    const targetType = (source as UploadOptions).targetType;
    if (!targetId || !targetType) {
      throw new Error("uploadMedia 需要 targetId 与 targetType（c2c / group）");
    }
    return this.upload(fileType, source as UploadOptions & { targetId: string; targetType: UploadScope });
  }

  /** 完整参数版本。 */
  async upload(fileType: MediaFileType, options: UploadOptions): Promise<UploadMediaResponse> {
    const sources = [options.url, options.fileData, options.buffer, options.localPath].filter(
      (value) => value !== undefined,
    );
    if (sources.length === 0) {
      throw new Error("上传需要提供 url / fileData / buffer / localPath 之一");
    }
    if (sources.length > 1) {
      throw new Error("url / fileData / buffer / localPath 只能提供其中一个");
    }
    if (!options.targetId || !options.targetType) {
      throw new Error("上传需要 targetId 与 targetType");
    }

    let fileData = options.fileData;
    let buffer: Buffer | undefined = options.buffer;
    let fileName = options.fileName;

    if (options.localPath) {
      buffer = await fs.promises.readFile(options.localPath);
      fileName ??= options.localPath.split(/[/\\]/).pop();
    } else if (options.fileData && isBase64Source(options.fileData)) {
      buffer = decodeBase64Source(options.fileData);
      fileData = undefined;
    }

    if (buffer) {
      const limit = getMaxUploadSize(fileType);
      if (buffer.length > limit) {
        throw new Error(
          `文件过大（${formatFileSize(buffer.length)}），${MediaFileType[fileType]} 单次上传上限为 ${formatFileSize(limit)}，请使用分块上传`,
        );
      }
      fileData = buffer.toString("base64");
      options.onProgress?.(buffer.length, buffer.length);
    }

    // 缓存命中
    if (fileData && this.cache) {
      const hash = md5(fileData);
      const cached = this.cache.get(hash, options.targetType, options.targetId, fileType);
      if (cached) {
        this.logger?.debug?.("[ska-bot:media] 上传缓存命中");
        return { file_uuid: "", file_info: cached, ttl: 0 };
      }
    }

    const body: Record<string, unknown> = {
      file_type: fileType,
      srv_send_msg: options.srvSendMsg === true,
    };
    if (options.url) body.url = options.url;
    else if (fileData) body.file_data = fileData;
    if (fileType === MediaFileType.FILE && fileName) {
      body.file_name = sanitizeFileName(fileName);
    }

    const token = await this.tokenManager.getAccessToken();
    const path = mediaUploadPath(options.targetType, options.targetId);

    const result = await withRetry(
      () =>
        this.client.request<UploadMediaResponse>(token, "POST", path, body, {
          redactBodyKeys: ["file_data"],
          uploadRequest: true,
        }),
      UPLOAD_RETRY_POLICY,
      this.logger,
    );

    if (fileData && result.file_info && result.ttl > 0 && this.cache) {
      this.cache.set(md5(fileData), options.targetType, options.targetId, fileType, result.file_info, result.file_uuid, result.ttl);
    }

    return result;
  }
}
