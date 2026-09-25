/**
 * 冒烟测试：启动真实 HTTP 服务，模拟平台回调完整链路。
 *
 * 验证：op:13 回调地址校验 → op:0 群消息 → 事件处理 → 消息发送（mock 上游）。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as http from "node:http";
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import { Bot } from "../src/bot.js";
import { createNodeServer } from "../src/node.js";
import { segment } from "../src/message/segment.js";
import { contentSanitizer, errorHandler, mentionGate, messageFilter } from "../src/middleware/builtin.js";

const APPID = "12345";
const SECRET = "smoke-test-secret-0123456789abcdef";
const PORT = 18099;

function signBody(timestamp: string, body: string): string {
  let seed = SECRET;
  while (seed.length < 32) seed += seed;
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(seed.slice(0, 32), "utf-8"),
    ]),
    format: "der",
    type: "pkcs8",
  });
  return cryptoSign(null, Buffer.from(timestamp + body, "utf-8"), privateKey).toString("hex");
}

/** 记录发往平台的消息。 */
const sentMessages: Array<{ url: string; body: Record<string, unknown> }> = [];

function installMockUpstream() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      let body: Record<string, unknown> = {};
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          body = {};
        }
      }

      if (url.includes("getAppAccessToken")) {
        return json({ access_token: "smoke-token", expires_in: 7200 });
      }
      if (url.endsWith("/users/@me")) {
        return json({ id: "bot-openid", username: "冒烟机器人" });
      }
      sentMessages.push({ url, body });
      return json({ id: "sent-1", timestamp: Date.now() });
    }),
  );
}

function json(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** 向本地服务发起一次回调。 */
function postWebhook(payload: unknown, options: { sign?: boolean } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(payload);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (options.sign !== false) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      headers["x-signature-timestamp"] = timestamp;
      headers["x-signature-ed25519"] = signBody(timestamp, raw);
    }

    const req = http.request(
      { host: "127.0.0.1", port: PORT, path: "/api/qq/webhook", method: "POST", headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on("error", reject);
    req.end(raw);
  });
}

let server: http.Server;
let bot: Bot;
const handled: string[] = [];

beforeAll(async () => {
  installMockUpstream();

  bot = new Bot({ appid: APPID, secret: SECRET, logger: false });

  // 与生产一致的中间件栈（注意顺序：先门控判断，再清洗文本）
  bot.use(errorHandler());
  bot.use(messageFilter({ skipSelfEcho: true, dedupWindowMs: 3000 }));
  bot.use(mentionGate({ requireMentionInGroup: true, alwaysAnswerC2C: true }));
  bot.use(contentSanitizer({ stripBotMention: true }));

  bot.on("message.group.at", async (msg) => {
    handled.push(`group:${msg.plain_text}`);
    await bot.group(msg.group_id!).send([segment.reply(msg.id), segment.text("冒烟通过")]);
  });

  bot.on("notice.group.member.increase", (event) => {
    handled.push(`member:${event.user_openid}`);
  });

  server = createNodeServer(bot, { port: PORT, path: "/api/qq/webhook" });
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllGlobals();
});

describe("冒烟：完整 Webhook 链路", () => {
  it("健康检查可用", async () => {
    const response = await new Promise<number>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: PORT, path: "/health" }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .on("error", reject);
    });
    expect(response).toBe(200);
  });

  it("op:13 回调地址校验返回签名", async () => {
    const response = await postWebhook(
      { op: 13, d: { plain_token: "smoke-token-value", event_ts: "1750000000" } },
      { sign: false },
    );

    expect(response.status).toBe(200);
    const payload = JSON.parse(response.body) as { plain_token: string; signature: string };
    expect(payload.plain_token).toBe("smoke-token-value");
    expect(payload.signature).toMatch(/^[0-9a-f]{128}$/);
  });

  it("op:0 群消息触发处理并成功回复", async () => {
    handled.length = 0;
    sentMessages.length = 0;

    const response = await postWebhook({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: {
        id: "smoke-msg-1",
        content: "<@!bot-openid> 冒烟测试",
        group_openid: "smoke-group",
        author: { member_openid: "smoke-user", username: "测试员" },
        timestamp: String(Date.now()),
        mentions: [{ id: "bot-openid", username: "冒烟机器人" }],
      },
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ op: 12, d: {} });

    // 等待异步事件处理完成
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(handled).toContain("group:冒烟测试");

    const reply = sentMessages.find((item) => item.url.includes("/v2/groups/smoke-group/messages"));
    expect(reply).toBeDefined();
    expect(reply!.body.msg_id).toBe("smoke-msg-1");
    expect(reply!.body.content).toBe("冒烟通过");
  });

  it("群成员加入事件被正确派发", async () => {
    handled.length = 0;

    await postWebhook({
      op: 0,
      t: "GROUP_MEMBER_ADD",
      d: { group_openid: "smoke-group", member_openid: "new-user", timestamp: String(Date.now()) },
    });

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(handled).toContain("member:new-user");
  });

  it("缺少签名头的请求被拒绝", async () => {
    const response = await postWebhook({ op: 0, t: "GROUP_AT_MESSAGE_CREATE", d: { id: "x" } }, { sign: false });
    expect(response.status).toBe(401);
  });

  it("错误路径返回 404", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port: PORT, path: "/wrong" }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
        .on("error", reject);
    });
    expect(status).toBe(404);
  });
});
