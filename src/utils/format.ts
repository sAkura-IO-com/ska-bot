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

/** 生成消息序号（0..65535），用于被动回复的去重。 */
export function getNextMsgSeq(seed: string): number {
  const timePart = Date.now() % 100_000_000;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) % 65536;
  }
  return (timePart ^ hash) % 65536;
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
