/**
 * 进程内事件去重缓存（LRU + TTL）。
 *
 * 只记住「最近见过的事件键」。容量满时淘汰最久未访问的条目；
 * 过期条目在读写时清掉。多实例要共享去重结果时，不要用这个实现，
 * 改为给 WebhookHandler 注入 `rememberEvent`。
 */

export const DEFAULT_REPLAY_CACHE_SIZE = 2048;

export class MemoryReplayCache {
  private readonly maxSize: number;
  /** 插入顺序即 LRU 顺序：最旧在前，最新在后。值为过期时间（毫秒）。 */
  private readonly entries = new Map<string, number>();

  constructor(maxSize = DEFAULT_REPLAY_CACHE_SIZE) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
  }

  /**
   * 记录一次事件键。
   *
   * @returns `true` 表示首次出现（调用方应分发），`false` 表示 TTL 内的重复。
   */
  remember(key: string, ttlMs: number, nowMs = Date.now()): boolean {
    this.purgeExpired(nowMs);

    const expiresAt = this.entries.get(key);
    if (expiresAt !== undefined && expiresAt > nowMs) {
      this.entries.delete(key);
      this.entries.set(key, expiresAt);
      return false;
    }

    if (expiresAt !== undefined) this.entries.delete(key);

    while (this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }

    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 0;
    this.entries.set(key, nowMs + ttl);
    return true;
  }

  get size(): number {
    return this.entries.size;
  }

  private purgeExpired(nowMs: number): void {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= nowMs) this.entries.delete(key);
    }
  }
}
