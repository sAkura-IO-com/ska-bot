/**
 * access_token 管理。
 *
 * Serverless 友好设计：
 *   - 实例级内存缓存（同一实例/热请求复用）；
 *   - 可通过 `TokenStore` 注入外部缓存（如 Upstash Redis / Vercel KV），
 *     在无状态实例之间共享 token，避免每次冷启动都换取；
 *   - 单飞（singleflight）：并发请求合并为一次 token 获取；
 *   - 提前刷新：剩余有效期不足 5 分钟时重新获取。
 */

import { CredentialError } from "../errors.js";
import { ApiError } from "../errors.js";
import { DEFAULT_TOKEN_BASE_URL } from "../constants.js";
import type { Logger } from "../types.js";
import { formatErrorMessage, redact } from "../utils/format.js";
import { TOKEN_RETRY_POLICY, withRetry } from "./retry.js";

/** token 缓存接口，可对接任意 KV 存储。 */
export interface TokenStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

/** 内存实现，默认使用。 */
export class MemoryTokenStore implements TokenStore {
  private readonly data = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string): Promise<string | null> {
    const item = this.data.get(key);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) {
      this.data.delete(key);
      return null;
    }
    return item.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.data.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }
}

const REFRESH_AHEAD_MS = 5 * 60 * 1000;

interface CachedToken {
  token: string;
  expiresAt: number;
}

export interface TokenManagerConfig {
  appid: string;
  secret: string;
  /** token 服务地址。 */
  baseUrl?: string;
  logger?: Logger;
  /** 外部缓存；默认使用进程内存。 */
  store?: TokenStore;
  /** 请求超时。 */
  timeoutMs?: number;
  userAgent?: string;
}

/** 管理 access_token 的获取、缓存与刷新。 */
export class TokenManager {
  private readonly appid: string;
  private readonly secret: string;
  private readonly baseUrl: string;
  private readonly logger?: Logger;
  private readonly store: TokenStore;
  private readonly timeoutMs: number;
  private readonly userAgent: string;

  private memory: CachedToken | null = null;
  private pending: Promise<string> | null = null;

  constructor(config: TokenManagerConfig) {
    if (!config.appid) throw new CredentialError("appid 不能为空");
    if (!config.secret) throw new CredentialError("secret 不能为空");
    this.appid = config.appid.trim();
    this.secret = config.secret.trim();
    this.baseUrl = (config.baseUrl ?? DEFAULT_TOKEN_BASE_URL).replace(/\/+$/, "");
    this.logger = config.logger;
    this.store = config.store ?? new MemoryTokenStore();
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.userAgent = config.userAgent ?? "ska-bot/0.2.1";
  }

  private get cacheKey(): string {
    return `ska-bot:token:${this.appid}`;
  }

  /** 获取有效 token，必要时刷新。 */
  async getAccessToken(): Promise<string> {
    if (this.memory && Date.now() < this.memory.expiresAt - REFRESH_AHEAD_MS) {
      return this.memory.token;
    }

    // 尝试外部缓存
    if (!this.memory) {
      const cached = await this.readFromStore();
      if (cached) return cached;
    }

    if (this.pending) return this.pending;

    this.pending = this.fetchAndCache().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** 强制刷新（token 失效时调用）。 */
  async refresh(): Promise<string> {
    this.memory = null;
    if (this.pending) return this.pending;
    this.pending = this.fetchAndCache().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** 清空缓存。 */
  clear(): void {
    this.memory = null;
  }

  /** 当前缓存的 token（可能已过期或为空）。 */
  peek(): string | null {
    return this.memory?.token ?? null;
  }

  private async readFromStore(): Promise<string | null> {
    if (this.store instanceof MemoryTokenStore) return null;
    try {
      const token = await this.store.get(this.cacheKey);
      if (!token) return null;
      this.memory = { token, expiresAt: Date.now() + 30 * 60 * 1000 };
      return token;
    } catch (error) {
      this.logger?.warn?.(`[ska-bot:token] 读取外部缓存失败: ${formatErrorMessage(error)}`);
      return null;
    }
  }

  private async fetchAndCache(): Promise<string> {
    const url = `${this.baseUrl}/app/getAppAccessToken`;

    const result = await withRetry(
      async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": this.userAgent,
            },
            body: JSON.stringify({ appId: this.appid, clientSecret: this.secret }),
            signal: controller.signal,
          });

          const rawBody = await response.text();

          if (!response.ok) {
            throw new ApiError(
              `获取 access_token 失败: HTTP ${response.status} ${rawBody.slice(0, 200)}`,
              response.status,
              "/app/getAppAccessToken",
            );
          }

          let data: { access_token?: string; expires_in?: number | string };
          try {
            data = JSON.parse(rawBody) as typeof data;
          } catch {
            throw new ApiError(
              `access_token 响应解析失败: ${rawBody.slice(0, 200)}`,
              0,
              "/app/getAppAccessToken",
            );
          }

          if (!data.access_token) {
            throw new ApiError(
              `获取 access_token 失败: ${rawBody.slice(0, 200)}`,
              0,
              "/app/getAppAccessToken",
              undefined,
              undefined,
            );
          }

          const expiresIn = Number(data.expires_in ?? 7200) || 7200;
          this.memory = {
            token: data.access_token,
            expiresAt: Date.now() + expiresIn * 1000,
          };

          this.logger?.debug?.(
            `[ska-bot:token] 已获取 token ${redact(data.access_token)}，有效期 ${expiresIn}s`,
          );

          return data.access_token;
        } finally {
          clearTimeout(timeoutId);
        }
      },
      TOKEN_RETRY_POLICY,
      this.logger,
    );

    // 写入外部缓存（留 10% 余量）
    try {
      const ttl = this.memory ? Math.max(30, Math.floor((this.memory.expiresAt - Date.now()) / 1000)) : 3600;
      await this.store.set(this.cacheKey, result, ttl);
    } catch (error) {
      this.logger?.warn?.(`[ska-bot:token] 写入外部缓存失败: ${formatErrorMessage(error)}`);
    }

    return result;
  }
}
