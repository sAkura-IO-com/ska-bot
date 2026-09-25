/**
 * 上传结果缓存。
 *
 * 平台对同一文件会返回带 TTL 的 `file_info`，在有效期内复用可避免重复上传。
 * 默认内存实现；Serverless 多实例场景可注入外部缓存。
 */

import type { KVStore } from "../storage/kv-store.js";
import type { UploadScope } from "../types.js";

export interface UploadCacheEntry {
  fileInfo: string;
  fileUuid: string;
  fileType: number;
  scope: UploadScope;
  targetId: string;
  expiresAt: number;
}

/** 上传缓存。 */
export class UploadCache {
  private readonly store = new Map<string, UploadCacheEntry>();
  private readonly external?: KVStore;
  private readonly maxEntries: number;

  constructor(options: { store?: KVStore; maxEntries?: number } = {}) {
    this.external = options.store;
    this.maxEntries = options.maxEntries ?? 500;
  }

  /** 计算缓存键。 */
  computeHash(fileData: string | Buffer): string {
    // 由调用方传入 md5 更佳；此处仅做键归一化
    return typeof fileData === "string" ? fileData : fileData.toString("hex");
  }

  private key(hash: string, scope: UploadScope, targetId: string, fileType: number): string {
    return `${scope}:${targetId}:${fileType}:${hash}`;
  }

  /** 同步查询（内存）。 */
  get(hash: string, scope: UploadScope, targetId: string, fileType: number): string | null {
    const key = this.key(hash, scope, targetId, fileType);
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.fileInfo;
  }

  /** 异步查询（支持外部存储）。 */
  async getAsync(
    hash: string,
    scope: UploadScope,
    targetId: string,
    fileType: number,
  ): Promise<string | null> {
    const memory = this.get(hash, scope, targetId, fileType);
    if (memory) return memory;
    if (!this.external) return null;
    try {
      const value = await this.external.get(this.key(hash, scope, targetId, fileType));
      if (!value) return null;
      const parsed = JSON.parse(value) as UploadCacheEntry;
      if (parsed.expiresAt <= Date.now()) return null;
      this.store.set(this.key(hash, scope, targetId, fileType), parsed);
      return parsed.fileInfo;
    } catch {
      return null;
    }
  }

  /** 写入缓存。 */
  set(
    hash: string,
    scope: UploadScope,
    targetId: string,
    fileType: number,
    fileInfo: string,
    fileUuid: string,
    ttl: number,
  ): void {
    const entry: UploadCacheEntry = {
      fileInfo,
      fileUuid,
      fileType,
      scope,
      targetId,
      expiresAt: Date.now() + ttl * 1000,
    };
    this.store.set(this.key(hash, scope, targetId, fileType), entry);
    this.prune();

    if (this.external) {
      void this.external
        .set(this.key(hash, scope, targetId, fileType), JSON.stringify(entry), ttl)
        .catch(() => undefined);
    }
  }

  /** 清空内存缓存。 */
  clear(): void {
    this.store.clear();
  }

  private prune(): void {
    if (this.store.size <= this.maxEntries) return;
    const now = Date.now();
    for (const [key, entry] of this.store) {
      if (entry.expiresAt <= now) this.store.delete(key);
    }
    // 仍然超限则按插入顺序淘汰
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }
}
