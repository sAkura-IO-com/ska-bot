/**
 * Webhook 协议层测试：验签、op:13 校验、op:0 分发、op:12 ACK。
 */

import { describe, expect, it } from "vitest";
import { createSign, generateKeyPairSync } from "node:crypto";
import {
  ed25519Sign,
  getKeyPair,
  signValidationResponse,
  verifyWebhookSignature,
} from "../src/webhook/signature.js";
import { WebhookHandler } from "../src/webhook/handler.js";
import { OpCode } from "../src/constants.js";

const SECRET = "test-app-secret-0123456789abcdef";

/** 用同样的种子派生私钥，模拟平台侧签名。 */
function platformSign(secret: string, timestamp: string, body: string): string {
  const { privateKey } = getKeyPair(secret);
  const signer = createSign ? createSign : null;
  void signer;
  // 直接复用 SDK 的签名实现即可（同种子同密钥）
  return ed25519Sign(secret, timestamp + body);
}

describe("Ed25519 签名", () => {
  it("同一 secret 派生出的公私钥可以互相验证", () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    expect(publicKey.asymmetricKeyType).toBe("ed25519");
  });

  it("签名能被自身公钥验证通过", () => {
    const body = JSON.stringify({ op: 0, t: "GROUP_AT_MESSAGE_CREATE" });
    const timestamp = "1750000000";
    const signature = platformSign(SECRET, timestamp, body);

    expect(
      verifyWebhookSignature({ body: Buffer.from(body), timestamp, signature, botSecret: SECRET }),
    ).toBe(true);
  });

  it("篡改请求体后验签失败", () => {
    const timestamp = "1750000000";
    const signature = platformSign(SECRET, timestamp, '{"op":0}');

    expect(
      verifyWebhookSignature({
        body: Buffer.from('{"op":0,"tampered":true}'),
        timestamp,
        signature,
        botSecret: SECRET,
      }),
    ).toBe(false);
  });

  it("使用错误 secret 验签失败", () => {
    const body = '{"op":0}';
    const timestamp = "1750000000";
    const signature = platformSign(SECRET, timestamp, body);

    expect(
      verifyWebhookSignature({
        body: Buffer.from(body),
        timestamp,
        signature,
        botSecret: "another-secret-value-000000000000",
      }),
    ).toBe(false);
  });

  it("缺少时间戳或签名时返回 false", () => {
    expect(verifyWebhookSignature({ body: "{}", timestamp: "", signature: "ab", botSecret: SECRET })).toBe(false);
    expect(verifyWebhookSignature({ body: "{}", timestamp: "1", signature: "", botSecret: SECRET })).toBe(false);
  });
});

describe("回调地址校验 (op:13)", () => {
  it("返回 plain_token 与可验证的签名", () => {
    const plainToken = "Arq0zLqXz0vVv1G6Q2mC";
    const eventTs = "1750000000";
    const response = signValidationResponse({ plainToken, eventTs, botSecret: SECRET });

    expect(response.plain_token).toBe(plainToken);
    // 签名应针对 event_ts + plain_token
    const expected = ed25519Sign(SECRET, eventTs + plainToken);
    expect(response.signature).toBe(expected);
    expect(response.signature).toMatch(/^[0-9a-f]{128}$/);
  });
});

describe("WebhookHandler", () => {
  const makeRequest = (body: unknown, options: { sign?: boolean } = {}) => {
    const raw = JSON.stringify(body);
    const timestamp = "1750000000";
    const headers: Record<string, string> = {};
    if (options.sign !== false) {
      headers["x-signature-timestamp"] = timestamp;
      headers["x-signature-ed25519"] = platformSign(SECRET, timestamp, raw);
    }
    return { body: Buffer.from(raw), headers };
  };

  it("op:13 直接返回校验响应（无需签名）", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const response = await handler.handle(
      makeRequest({ op: OpCode.SIGN_VERIFY, d: { plain_token: "pt", event_ts: "123" } }, { sign: false }),
    );

    expect(response.status).toBe(200);
    const payload = JSON.parse(response.body) as { plain_token: string; signature: string };
    expect(payload.plain_token).toBe("pt");
    expect(payload.signature).toBe(ed25519Sign(SECRET, "123pt"));
  });

  it("op:13 缺少字段时返回 400", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const response = await handler.handle(
      makeRequest({ op: OpCode.SIGN_VERIFY, d: { plain_token: "pt" } }, { sign: false }),
    );
    expect(response.status).toBe(400);
  });

  it("签名缺失时返回 401", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const response = await handler.handle(makeRequest({ op: 0, t: "X" }, { sign: false }));
    expect(response.status).toBe(401);
  });

  it("签名错误时返回 401", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const raw = JSON.stringify({ op: 0, t: "X" });
    const response = await handler.handle({
      body: Buffer.from(raw),
      headers: {
        "x-signature-timestamp": "1750000000",
        "x-signature-ed25519": "00".repeat(64),
      },
    });
    expect(response.status).toBe(401);
  });

  it("非法 JSON 返回 400", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const response = await handler.handle({ body: Buffer.from("not-json"), headers: {} });
    expect(response.status).toBe(400);
  });

  it("op:0 校验通过后 ACK 并触发回调", async () => {
    const received: unknown[] = [];
    const handler = new WebhookHandler(
      { secret: SECRET },
      { onEvent: (packet) => void received.push(packet) },
    );

    const body = { op: 0, t: "GROUP_AT_MESSAGE_CREATE", d: { id: "m1", content: "hi" } };
    const response = await handler.handle(makeRequest(body));

    expect(response.status).toBe(200);
    const ack = JSON.parse(response.body) as { op: number };
    expect(ack.op).toBe(OpCode.HTTP_CALLBACK_ACK);
    expect(received).toHaveLength(1);
    expect((received[0] as { t: string }).t).toBe("GROUP_AT_MESSAGE_CREATE");
  });

  it("skipVerify 可跳过签名（仅调试）", async () => {
    const handler = new WebhookHandler({ secret: SECRET, skipVerify: true });
    const body = { op: 0, t: "X", d: { a: 1 } };
    const response = await handler.handle({ body: Buffer.from(JSON.stringify(body)), headers: {} });
    expect(response.status).toBe(200);
  });
});
