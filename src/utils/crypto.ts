/**
 * 加密与摘要工具。
 */

import { createHash, randomUUID } from "node:crypto";

/** 计算 md5 摘要（十六进制）。 */
export function md5(input: string | Buffer): string {
  return createHash("md5")
    .update(typeof input === "string" ? Buffer.from(input, "utf-8") : input)
    .digest("hex");
}

/** 计算 sha1 摘要（十六进制）。 */
export function sha1(input: string | Buffer): string {
  return createHash("sha1")
    .update(typeof input === "string" ? Buffer.from(input, "utf-8") : input)
    .digest("hex");
}

/** 计算 Buffer 前 N 字节的 md5。 */
export function md5Prefix(input: Buffer, length: number): string {
  return createHash("md5").update(input.subarray(0, length)).digest("hex");
}

/** 生成唯一标识。 */
export function uuid(): string {
  return randomUUID();
}

/** 生成随机十六进制串。 */
export function randomHex(bytes = 8): string {
  return createHash("sha1")
    .update(`${Date.now()}-${Math.random()}-${randomUUID()}`)
    .digest("hex")
    .slice(0, bytes * 2);
}
