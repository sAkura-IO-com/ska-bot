/**
 * 平台 REST 客户端。
 *
 * - 实例化配置，无模块级全局状态；
 * - 抛出结构化 `ApiError`（含 httpStatus / bizCode / path）；
 * - 兼容 CDN 返回 HTML 错误页的情况。
 */

import { ApiError } from "../errors.js";
import { DEFAULT_API_BASE_URL } from "../constants.js";
import type { Logger } from "../types.js";
import { formatErrorMessage } from "../utils/format.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export interface ApiClientConfig {
  /** API 根地址，默认 `https://api.sgroup.qq.com`。 */
  baseUrl?: string;
  /** 常规请求超时。 */
  defaultTimeoutMs?: number;
  /** 上传类请求超时。 */
  uploadTimeoutMs?: number;
  logger?: Logger;
  /** User-Agent。 */
  userAgent?: string;
}

export interface RequestOptions {
  timeoutMs?: number;
  /** 日志中需要脱敏的字段。 */
  redactBodyKeys?: string[];
  /** 是否按上传类请求处理（更长超时）。 */
  uploadRequest?: boolean;
  /** 外部中断信号。 */
  signal?: AbortSignal;
}

/** 带鉴权的 HTTP 客户端。 */
export class ApiClient {
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly userAgent: string;
  private readonly logger?: Logger;

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = (config.baseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.uploadTimeoutMs = config.uploadTimeoutMs ?? UPLOAD_TIMEOUT_MS;
    this.userAgent = config.userAgent ?? "ska-bot/0.1.0";
    this.logger = config.logger;
  }

  get apiBaseUrl(): string {
    return this.baseUrl;
  }

  /** 发起一次鉴权请求。 */
  async request<T = unknown>(
    accessToken: string,
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    const url = path.startsWith("http") ? path : `${this.baseUrl}${path}`;
    const isUpload =
      options.uploadRequest === true ||
      path.includes("/files") ||
      path.includes("/upload_prepare") ||
      path.includes("/upload_part_finish");
    const timeout = options.timeoutMs ?? (isUpload ? this.uploadTimeoutMs : this.defaultTimeoutMs);

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const headers: Record<string, string> = {
      Authorization: `QQBot ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": this.userAgent,
    };

    const init: RequestInit = { method, headers, signal: controller.signal };
    if (body !== undefined) init.body = JSON.stringify(body);

    this.logger?.debug?.(`[ska-bot:api] >>> ${method} ${url}`);
    if (body !== undefined && this.logger?.debug) {
      this.logger.debug(`[ska-bot:api] >>> body: ${this.redactBody(body, options.redactBodyKeys)}`);
    }

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (controller.signal.aborted && !options.signal?.aborted) {
        throw new ApiError(`请求超时 [${path}]，超过 ${timeout}ms`, 0, path);
      }
      throw new ApiError(`网络错误 [${path}]: ${formatErrorMessage(error)}`, 0, path);
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }

    const rawBody = await response.text().catch(() => "");
    const traceId = response.headers.get("x-tps-trace-id") ?? "";
    this.logger?.debug?.(
      `[ska-bot:api] <<< ${response.status} ${response.statusText}${traceId ? ` trace=${traceId}` : ""}`,
    );

    const contentType = response.headers.get("content-type") ?? "";
    const looksHtml = contentType.includes("text/html") || rawBody.trimStart().startsWith("<");

    if (!response.ok) {
      if (looksHtml) {
        const hint =
          response.status === 429
            ? "请求过于频繁，已被限流"
            : response.status >= 500
              ? "平台服务异常，请稍后重试"
              : `开放平台返回 HTTP ${response.status}`;
        throw new ApiError(`${hint}（${path}）`, response.status, path);
      }
      throw this.parseError(response.status, path, rawBody);
    }

    if (looksHtml) {
      throw new ApiError(`平台返回非 JSON 响应（${path}），请稍后重试`, response.status, path);
    }

    if (!rawBody) return {} as T;

    try {
      return JSON.parse(rawBody) as T;
    } catch {
      throw new ApiError(`响应解析失败 [${path}]: ${rawBody.slice(0, 200)}`, response.status, path);
    }
  }

  private parseError(status: number, path: string, rawBody: string): ApiError {
    try {
      const parsed = JSON.parse(rawBody) as {
        message?: string;
        code?: number;
        err_code?: number;
        trace_id?: string;
      };
      const bizCode = parsed.code ?? parsed.err_code;
      const message = parsed.message ?? rawBody.slice(0, 200);
      return new ApiError(`API 错误 [${path}]: ${message}`, status, path, bizCode, parsed.message);
    } catch {
      return new ApiError(`API 错误 [${path}] HTTP ${status}: ${rawBody.slice(0, 200)}`, status, path);
    }
  }

  private redactBody(body: unknown, keys?: string[]): string {
    if (typeof body !== "object" || body === null) return String(body);
    const clone: Record<string, unknown> = { ...(body as Record<string, unknown>) };
    for (const key of keys ?? ["file_data"]) {
      if (typeof clone[key] === "string") {
        clone[key] = `<已脱敏 ${(clone[key] as string).length} 字符>`;
      }
    }
    return JSON.stringify(clone);
  }
}
