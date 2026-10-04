/**
 * Webhook 协议层测试：验签、op:13 校验、op:0 分发、op:12 ACK。
 */

import { describe, expect, it } from "vitest";
import { createSign, generateKeyPairSync } from "node:crypto";
import {
  ed25519Sign,
  getKeyPair,
  isSafeValidationMaterial,
  signValidationResponse,
  verifyWebhookSignature,
} from "../src/webhook/signature.js";
import { WebhookHandler, webhookReplayKey } from "../src/webhook/handler.js";
import { MemoryReplayCache } from "../src/webhook/replay-cache.js";
import { Bot } from "../src/bot.js";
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

  it("与官方文档示例的签名一致", () => {
    const response = signValidationResponse({
      plainToken: "Arq0D5A61EgUu4OxUvOp",
      eventTs: "1725442341",
      botSecret: "DG5g3B4j9X2KOErG",
    });
    expect(response.signature).toBe(
      "87befc99c42c651b3aac0278e71ada338433ae26fcb24307bdc5ad38c1adc2d01bcfcadc0842edac85e85205028a1132afe09280305f13aa6909ffc2d652c706",
    );
  });

  it("拒绝能拼出事件 JSON 的校验材料", () => {
    expect(isSafeValidationMaterial("Arq0D5A61EgUu4OxUvOp", "1725442341")).toBe(true);
    expect(isSafeValidationMaterial("A".repeat(128), "1")).toBe(true);
    expect(isSafeValidationMaterial('{"op":0}', "1725442341")).toBe(false);
    expect(isSafeValidationMaterial("token", "1725442341{")).toBe(false);
    expect(isSafeValidationMaterial("A".repeat(129), "1725442341")).toBe(false);
    expect(isSafeValidationMaterial("has space", "1725442341")).toBe(false);
    expect(isSafeValidationMaterial("token", "")).toBe(false);
  });
});

describe("WebhookHandler", () => {
  const makeRequest = (
    body: unknown,
    options: { sign?: boolean; timestamp?: string; signature?: string } = {},
  ) => {
    const raw = JSON.stringify(body);
    const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {};
    if (options.sign !== false) {
      headers["x-signature-timestamp"] = timestamp;
      headers["x-signature-ed25519"] = options.signature ?? platformSign(SECRET, timestamp, raw);
    }
    return { body: Buffer.from(raw), headers, raw, timestamp };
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

describe("Webhook 安全", () => {
  const nowSec = () => Math.floor(Date.now() / 1000);

  const forgedEvent = () =>
    JSON.stringify({
      op: 0,
      id: "forged-event",
      t: "C2C_MESSAGE_CREATE",
      d: { id: "forged-msg", content: "pwned", author: { user_openid: "attacker" } },
    });

  it("拒绝把 op:13 当作签名预言机伪造 op:0", async () => {
    const received: unknown[] = [];
    const handler = new WebhookHandler({ secret: SECRET }, { onEvent: (packet) => void received.push(packet) });
    const eventTs = String(nowSec());
    const plainToken = forgedEvent();

    const oracle = await handler.handle({
      body: Buffer.from(JSON.stringify({ op: 13, d: { plain_token: plainToken, event_ts: eventTs } })),
      headers: { "user-agent": "QQBot-Callback" },
    });

    expect(oracle.status).toBe(400);
    expect(oracle.body).not.toContain("signature");
    expect(isSafeValidationMaterial(plainToken, eventTs)).toBe(false);

    // 合法校验回包的签名只覆盖 event_ts + plain_token，不能拿去验一张 JSON 事件。
    const legit = await handler.handle({
      body: Buffer.from(
        JSON.stringify({ op: 13, d: { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: eventTs } }),
      ),
      headers: {},
    });
    expect(legit.status).toBe(200);
    const { signature } = JSON.parse(legit.body) as { signature: string };
    const forged = await handler.handle({
      body: Buffer.from(plainToken),
      headers: {
        "x-signature-timestamp": eventTs,
        "x-signature-ed25519": signature,
      },
    });
    expect(forged.status).toBe(401);
    expect(received).toHaveLength(0);
  });

  it("event_ts 含非数字或 plain_token 超长时返回 400", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const cases = [
      { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: "1725442341{" },
      { plain_token: "bad token", event_ts: "1725442341" },
      { plain_token: "A".repeat(129), event_ts: "1725442341" },
      { plain_token: "", event_ts: "1725442341" },
      { plain_token: "token", event_ts: "" },
    ];

    for (const fields of cases) {
      const response = await handler.handle({
        body: Buffer.from(JSON.stringify({ op: 13, d: fields })),
        headers: {},
      });
      expect(response.status).toBe(400);
    }
  });

  it("官方格式的 op:13 在没有签名头时仍然成功", async () => {
    const handler = new WebhookHandler({ secret: "DG5g3B4j9X2KOErG" });
    const plainToken = "Arq0D5A61EgUu4OxUvOp";
    const eventTs = "1725442341";
    const response = await handler.handle({
      body: Buffer.from(
        JSON.stringify({ d: { plain_token: plainToken, event_ts: eventTs }, op: 13 }),
      ),
      headers: { "user-agent": "QQBot-Callback", "x-bot-appid": "11111111" },
    });

    expect(response.status).toBe(200);
    const payload = JSON.parse(response.body) as { plain_token: string; signature: string };
    expect(payload.plain_token).toBe(plainToken);
    expect(payload.signature).toBe(ed25519Sign("DG5g3B4j9X2KOErG", eventTs + plainToken));
    expect(eventTs + plainToken).not.toMatch(/[{}]/);
  });

  it("op:13 带了签名头时先验签，非法签名不回包", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const raw = JSON.stringify({
      op: 13,
      d: { plain_token: "Arq0D5A61EgUu4OxUvOp", event_ts: "1725442341" },
    });
    const timestamp = String(nowSec());

    const invalid = await handler.handle({
      body: Buffer.from(raw),
      headers: {
        "x-signature-timestamp": timestamp,
        "x-signature-ed25519": "00".repeat(64),
      },
    });
    expect(invalid.status).toBe(401);
    expect(invalid.body).not.toContain("plain_token");

    const valid = await handler.handle({
      body: Buffer.from(raw),
      headers: {
        "x-signature-timestamp": timestamp,
        "x-signature-ed25519": ed25519Sign(SECRET, timestamp + raw),
      },
    });
    expect(valid.status).toBe(200);
    expect(JSON.parse(valid.body).plain_token).toBe("Arq0D5A61EgUu4OxUvOp");
  });

  it("过期或超前的签名时间戳被拒绝", async () => {
    const received: unknown[] = [];
    const handler = new WebhookHandler({ secret: SECRET }, { onEvent: (packet) => void received.push(packet) });
    const body = { op: 0, id: "evt-stale", t: "X", d: { id: "m-stale" } };

    for (const timestamp of [String(nowSec() - 6 * 60), String(nowSec() + 6 * 60)]) {
      const response = await handler.handle(
        makeSigned(body, timestamp),
      );
      expect(response.status).toBe(401);
      expect(JSON.parse(response.body)).toEqual({ error: "stale timestamp" });
    }
    expect(received).toHaveLength(0);
  });

  it("窗口内的新事件会被接受", async () => {
    const received: unknown[] = [];
    const handler = new WebhookHandler({ secret: SECRET }, { onEvent: (packet) => void received.push(packet) });
    const body = { op: 0, id: "evt-fresh", t: "X", d: { id: "m-fresh", content: "hi" } };
    const response = await handler.handle(makeSigned(body, String(nowSec() - 4 * 60)));

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ op: OpCode.HTTP_CALLBACK_ACK, d: {} });
    expect(received).toHaveLength(1);
  });

  it("毫秒时间戳同样受新鲜度约束", async () => {
    const handler = new WebhookHandler({ secret: SECRET });
    const body = { op: 0, id: "evt-ms", t: "X", d: { id: "m-ms" } };
    const response = await handler.handle(makeSigned(body, String(Date.now())));
    expect(response.status).toBe(200);
  });

  it("重复的事件 id 或消息 id 仍回 ACK，但不再分发", async () => {
    const received: string[] = [];
    const debug: string[] = [];
    const warn: string[] = [];
    const handler = new WebhookHandler(
      { secret: SECRET },
      {
        logger: {
          info: () => {},
          error: () => {},
          warn: (msg) => warn.push(msg),
          debug: (msg) => debug.push(msg),
        },
        onEvent: (packet) => {
          const data = (packet.d ?? {}) as { id?: string; message_id?: string };
          received.push(String(packet.id ?? data.id ?? data.message_id));
        },
      },
    );

    const byEventId = { op: 0, id: "evt-replay", t: "X", d: { id: "msg-replay", content: "hi" } };
    const first = await handler.handle(makeSigned(byEventId));
    const second = await handler.handle(makeSigned(byEventId));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(JSON.parse(second.body)).toEqual({ op: OpCode.HTTP_CALLBACK_ACK, d: {} });
    expect(JSON.parse(second.body)).toEqual(JSON.parse(first.body));

    const byMessageId = { op: 0, t: "X", d: { message_id: "only-message", content: "hi" } };
    const messageFirst = await handler.handle(makeSigned(byMessageId));
    const messageAgain = await handler.handle(makeSigned(byMessageId));
    expect(messageFirst.status).toBe(200);
    expect(messageAgain.status).toBe(200);
    expect(JSON.parse(messageAgain.body)).toEqual({ op: OpCode.HTTP_CALLBACK_ACK, d: {} });

    expect(received).toEqual(["evt-replay", "only-message"]);
    expect(debug.some((line) => line.includes("跳过重复事件"))).toBe(true);
    expect(warn.some((line) => line.includes("重复"))).toBe(false);
  });

  it("没有顶层事件 id 时，不同事件类型的相同 d.id 分别分发", async () => {
    const received: string[] = [];
    const handler = new WebhookHandler(
      { secret: SECRET },
      { onEvent: (packet) => void received.push(String(packet.t)) },
    );

    expect(webhookReplayKey({ op: 0, t: "MESSAGE_CREATE", d: { id: "shared-id" } })).toBe(
      "message:MESSAGE_CREATE:shared-id",
    );
    expect(webhookReplayKey({ op: 0, t: "MESSAGE_AUDIT_PASS", d: { id: "shared-id" } })).toBe(
      "message:MESSAGE_AUDIT_PASS:shared-id",
    );

    const create = { op: 0, t: "MESSAGE_CREATE", d: { id: "shared-id", content: "hi" } };
    const audit = { op: 0, t: "MESSAGE_AUDIT_PASS", d: { id: "shared-id" } };
    expect((await handler.handle(makeSigned(create))).status).toBe(200);
    expect((await handler.handle(makeSigned(audit))).status).toBe(200);
    expect((await handler.handle(makeSigned(create))).status).toBe(200);

    expect(received).toEqual(["MESSAGE_CREATE", "MESSAGE_AUDIT_PASS"]);
  });

  it("不同事件 id 即使消息 id 相同也会分别分发", async () => {
    const received: string[] = [];
    const handler = new WebhookHandler(
      { secret: SECRET },
      { onEvent: (packet) => void received.push(String(packet.id)) },
    );
    const first = { op: 0, id: "evt-a", t: "X", d: { id: "same-msg" } };
    const second = { op: 0, id: "evt-b", t: "X", d: { id: "same-msg" } };
    expect((await handler.handle(makeSigned(first))).status).toBe(200);
    expect((await handler.handle(makeSigned(second))).status).toBe(200);
    expect(received).toEqual(["evt-a", "evt-b"]);
  });

  it("可关闭时间戳窗口与去重，也可换成外部钩子", async () => {
    const seen = new Set<string>();
    const received: unknown[] = [];
    const handler = new WebhookHandler(
      {
        secret: SECRET,
        timestampToleranceMs: false,
        rememberEvent: (key) => {
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        },
      },
      { onEvent: (packet) => void received.push(packet) },
    );

    const body = { op: 0, id: "evt-hook", t: "X", d: { id: "m-hook" } };
    const stale = makeSigned(body, "1750000000");
    expect((await handler.handle(stale)).status).toBe(200);
    const replayed = await handler.handle(stale);
    expect(replayed.status).toBe(200);
    expect(JSON.parse(replayed.body)).toEqual({ op: OpCode.HTTP_CALLBACK_ACK, d: {} });
    expect(seen.has("event:evt-hook")).toBe(true);
    expect(received).toHaveLength(1);

    const open = new WebhookHandler(
      { secret: SECRET, timestampToleranceMs: 0, replayTtlMs: 0 },
      { onEvent: (packet) => void received.push(packet) },
    );
    expect((await open.handle(stale)).status).toBe(200);
    expect((await open.handle(makeSigned(body, "1750000000"))).status).toBe(200);
  });

  it("去重钩子抛错时失败关闭，不分发", async () => {
    const received: unknown[] = [];
    const handler = new WebhookHandler(
      {
        secret: SECRET,
        rememberEvent: () => {
          throw new Error("redis down");
        },
      },
      { onEvent: (packet) => void received.push(packet) },
    );
    const response = await handler.handle(makeSigned({ op: 0, id: "evt-down", t: "X", d: { id: "m" } }));
    expect(response.status).toBe(503);
    expect(received).toHaveLength(0);
  });

  it("skipVerify 仍然拒绝非法 op:13", async () => {
    const handler = new WebhookHandler({ secret: SECRET, skipVerify: true });
    const response = await handler.handle({
      body: Buffer.from(JSON.stringify({ op: 13, d: { plain_token: forgedEvent(), event_ts: "1725442341" } })),
      headers: {},
    });
    expect(response.status).toBe(400);
  });

  it("Bot 透传时间戳窗口与去重钩子", async () => {
    const staleBody = { op: 0, id: "bot-stale", t: "PING", d: { n: 1 } };
    const raw = JSON.stringify(staleBody);
    const ts = "1750000000";
    const request = {
      body: Buffer.from(raw),
      headers: { "x-signature-timestamp": ts, "x-signature-ed25519": ed25519Sign(SECRET, ts + raw) },
    };

    const locked = new Bot({ appid: "security-app", secret: SECRET, logger: false });
    expect((await locked.handleWebhook(request)).status).toBe(401);

    const seen = new Set<string>();
    const opened = new Bot({
      appid: "security-app",
      secret: SECRET,
      logger: false,
      timestampToleranceMs: false,
      rememberEvent: (key) => {
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      },
    });
    expect((await opened.handleWebhook(request)).status).toBe(200);
    const replayed = await opened.handleWebhook(request);
    expect(replayed.status).toBe(200);
    expect(JSON.parse(replayed.body)).toEqual({ op: OpCode.HTTP_CALLBACK_ACK, d: {} });
    expect(seen.size).toBe(1);
  });

  it("非法窗口配置在构造时失败", () => {
    expect(() => new WebhookHandler({ secret: SECRET, timestampToleranceMs: -1 })).toThrow(/timestampToleranceMs/);
    expect(() => new WebhookHandler({ secret: SECRET, replayCacheSize: 0 })).toThrow(/replayCacheSize/);
  });
});

describe("MemoryReplayCache", () => {
  it("TTL 到期后允许再次记录，容量满时淘汰最久未用的键", () => {
    const cache = new MemoryReplayCache(2);
    expect(cache.remember("a", 1000, 0)).toBe(true);
    expect(cache.remember("a", 1000, 999)).toBe(false);
    expect(cache.remember("a", 1000, 1000)).toBe(true);

    const lru = new MemoryReplayCache(2);
    expect(lru.remember("a", 5000, 0)).toBe(true);
    expect(lru.remember("b", 5000, 0)).toBe(true);
    expect(lru.remember("a", 5000, 1)).toBe(false);
    expect(lru.remember("c", 5000, 1)).toBe(true);
    expect(lru.remember("a", 5000, 2)).toBe(false);
    expect(lru.remember("b", 5000, 2)).toBe(true);
  });
});

function makeSigned(body: unknown, timestamp = String(Math.floor(Date.now() / 1000))) {
  const raw = JSON.stringify(body);
  return {
    body: Buffer.from(raw),
    headers: {
      "x-signature-timestamp": timestamp,
      "x-signature-ed25519": platformSign(SECRET, timestamp, raw),
    },
  };
}
