/**
 * 通用工具函数。
 */

import type { MessageResponse } from "../types.js";

/** 安全地格式化错误信息。 */
export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** 人类可读的文件大小。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)}GB`;
}

/**
 * 消息序号分配器。
 *
 * 平台要求同一 `msg_id` 的多条被动回复使用**互不相同**的 `msg_seq`，
 * 最多 5 条。纯哈希方案在同一毫秒内可能撞号，因此这里在哈希基础上
 * 叠加按 `seed` 维度递增的计数器，保证同一消息的多条回复序号互异。
 */
interface MsgSeqCounter {
  /** 该 seed 已发出的条数，下次调用再加一。 */
  value: number;
  updatedAt: number;
  /** 首次见到该 seed 时确定，之后不再随时间变化。 */
  base: number;
}

const msgSeqCounters = new Map<string, MsgSeqCounter>();
const MSG_SEQ_COUNTER_MAX = 2000;
const MSG_SEQ_COUNTER_TTL_MS = 10 * 60 * 1000;

/** 由 seed 得到 0..65535 的散列，用来错开不同消息的起始序号。 */
function hashSeed(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 65_536;
  }
  return hash;
}

/** 生成消息序号（0..65535），同一 seed 内递增且不重复。 */
export function getNextMsgSeq(seed: string): number {
  const now = Date.now();
  const existing = msgSeqCounters.get(seed);
  // 基数只在首次出现时取一次。若每次都混入 Date.now()，跨毫秒的异或会抵消计数器。
  const base = existing?.base ?? ((now % 100_000_000) ^ hashSeed(seed)) % 65_536;
  const counter = existing?.value ?? 0;
  msgSeqCounters.set(seed, { value: (counter + 1) % 65_536, updatedAt: now, base });
  pruneMsgSeqCounters(now);

  return (base + counter) % 65_536;
}

/**
 * 为一个 `msg_id` 预分配连续的 `msg_seq` 序列。
 *
 * ```ts
 * const [a, b, c] = allocateMsgSeq(msgId, 3);  // a / a+1 / a+2（模 65536）
 * ```
 *
 * 场景：一次被动回复需要发多条消息（平台上限 5 条）时，
 * 用返回的序列逐条发送即可避免撞号。
 */
export function allocateMsgSeq(seed: string, count: number): number[] {
  const total = Math.max(0, count);
  return Array.from({ length: total }, () => getNextMsgSeq(seed));
}

/** 淘汰过期计数器，避免内存无界增长。 */
function pruneMsgSeqCounters(now: number): void {
  if (msgSeqCounters.size <= MSG_SEQ_COUNTER_MAX) return;

  for (const [key, entry] of msgSeqCounters) {
    if (now - entry.updatedAt > MSG_SEQ_COUNTER_TTL_MS) {
      msgSeqCounters.delete(key);
    }
  }

  // 仍然超限时按插入顺序淘汰最旧的（Map 保持插入顺序）
  if (msgSeqCounters.size > MSG_SEQ_COUNTER_MAX) {
    const overflow = msgSeqCounters.size - MSG_SEQ_COUNTER_MAX;
    let removed = 0;
    for (const key of msgSeqCounters.keys()) {
      msgSeqCounters.delete(key);
      if (++removed >= overflow) break;
    }
  }
}

/** 生成随机整数。 */
export function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** 延迟。 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 剔除对象中的 undefined 字段。 */
export function compact<T extends Record<string, unknown>>(obj: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) result[key] = value;
  }
  return result as T;
}

/** 判断响应体是否为审核中。 */
export function isAuditResult(value: unknown): value is { message_audit: { audit_id: string } } {
  return (
    typeof value === "object" &&
    value !== null &&
    "message_audit" in value &&
    typeof (value as { message_audit?: unknown }).message_audit === "object"
  );
}

/** 归一化发送结果：审核中的消息返回审核 ID。 */
export function normalizeSendResult(
  result: MessageResponse | { message_audit: { audit_id: string } },
): MessageResponse {
  if (isAuditResult(result)) {
    return {
      id: result.message_audit.audit_id,
      timestamp: Date.now(),
      audit_status: "pending",
    };
  }
  return result;
}

/** 转义正则特殊字符。 */
export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 隐藏敏感信息。 */
export function redact(value: string, keep = 4): string {
  if (value.length <= keep) return "***";
  return `${value.slice(0, keep)}***`;
}
