/**
 * 可插拔键值存储。
 *
 * Serverless 无状态场景下，内存状态会在实例回收后丢失，
 * 因此会话类数据统一走 `KVStore` 抽象：
 *   - `MemoryKVStore` — 单实例内存（默认，进程内有效）
 *   - `FileKVStore`   — 本地文件（自建服务器 / 有持久磁盘的容器）
 *   - 自定义实现       — Upstash Redis / Vercel KV / 云数据库等
 */

/** 键值存储接口。 */
export interface KVStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
  /** 可选：按前缀列出键。 */
  keys?(prefix?: string): Promise<string[]>;
}

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

/** 进程内内存实现。 */
export class MemoryKVStore implements KVStore {
  private readonly data = new Map<string, MemoryEntry>();

  async get(key: string): Promise<string | null> {
    const entry = this.data.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.data.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.data.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null,
    });
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }

  async keys(prefix?: string): Promise<string[]> {
    const now = Date.now();
    const result: string[] = [];
    for (const [key, entry] of this.data) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) continue;
      if (prefix && !key.startsWith(prefix)) continue;
      result.push(key);
    }
    return result;
  }
}

/** 遍历所有存储条目（含内存实现），供调试使用。 */
export interface KVStoreWithKeys extends KVStore {
  keys(prefix?: string): Promise<string[]>;
}
