/**
 * Webhook 签名校验（Ed25519）。
 *
 * 平台侧规则：
 *   1. 用 Bot Secret 补足/截断到 32 字节作为 Ed25519 私钥种子；
 *   2. 平台对 `timestamp + body` 签名，随请求头下发；
 *   3. 回调地址校验（op:13）需对 `event_ts + plain_token` 签名后回包。
 *
 * 全部基于 `node:crypto`，无第三方依赖。
 */

import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/**
 * 由 Bot Secret 派生 32 字节 Ed25519 种子。
 * 规则：长度不足 32 时自我复制，直至超过 32，再截断。
 */
function deriveSeed(botSecret: string): Buffer {
  let seed = botSecret;
  while (seed.length < 32) {
    seed += seed;
  }
  return Buffer.from(seed.slice(0, 32), "utf-8");
}

interface KeyPair {
  privateKey: ReturnType<typeof createPrivateKey>;
  publicKey: ReturnType<typeof createPublicKey>;
}

const keyPairCache = new Map<string, KeyPair>();

/** 由 Bot Secret 生成 Ed25519 密钥对（带缓存）。 */
export function getKeyPair(botSecret: string): KeyPair {
  const cached = keyPairCache.get(botSecret);
  if (cached) return cached;

  const seed = deriveSeed(botSecret);
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const pair: KeyPair = { privateKey, publicKey: createPublicKey(privateKey) };
  keyPairCache.set(botSecret, pair);
  return pair;
}

/** 使用 Bot Secret 对应的私钥签名，返回十六进制字符串。 */
export function ed25519Sign(botSecret: string, message: string | Buffer): string {
  const { privateKey } = getKeyPair(botSecret);
  const data = typeof message === "string" ? Buffer.from(message, "utf-8") : message;
  return cryptoSign(null, data, privateKey).toString("hex");
}

/**
 * 校验平台下发的请求签名。
 *
 * @param body 原始请求体
 * @param timestamp 请求头 `X-Signature-Timestamp`
 * @param signature 请求头 `X-Signature-Ed25519`（hex）
 * @param botSecret Bot Secret
 */
export function verifyWebhookSignature(params: {
  body: Buffer | string;
  timestamp: string;
  signature: string;
  botSecret: string;
}): boolean {
  const { body, timestamp, signature, botSecret } = params;
  if (!timestamp || !signature) return false;

  try {
    const { publicKey } = getKeyPair(botSecret);
    const bodyBuf = typeof body === "string" ? Buffer.from(body, "utf-8") : body;
    const message = Buffer.concat([Buffer.from(timestamp, "utf-8"), bodyBuf]);
    return cryptoVerify(null, message, publicKey, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

/** 生成回调地址校验（op:13）响应体。 */
export function signValidationResponse(params: {
  plainToken: string;
  eventTs: string;
  botSecret: string;
}): { plain_token: string; signature: string } {
  const { plainToken, eventTs, botSecret } = params;
  return {
    plain_token: plainToken,
    signature: ed25519Sign(botSecret, eventTs + plainToken),
  };
}
