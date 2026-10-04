/**
 * Bot 端到端集成测试。
 *
 * 用 mock fetch 拦截平台 HTTP 调用，验证：
 *   - Webhook 请求 → 事件解析 → 中间件 → 事件回调 → 消息发送全链路；
 *   - 事件订阅的层级派发；
 *   - 中间件短路与错误兜底；
 *   - 媒体上传与 reply 语义。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign } from "node:crypto";
import { Bot } from "../src/bot.js";
import { segment } from "../src/message/segment.js";
import { errorHandler, mentionGate, messageFilter, contentSanitizer, rateLimiter } from "../src/middleware/builtin.js";
import { MediaFileType } from "../src/types.js";
import type { MessageEvent } from "../src/events/types.js";

const APPID = "10001";
const SECRET = "a-very-secret-value-0123456789ab";

/** 与 SDK 一致的密钥派生，用于模拟平台侧签名。 */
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
  createPublicKey(privateKey);
  return cryptoSign(null, Buffer.from(timestamp + body, "utf-8"), privateKey).toString("hex");
}

interface MockCall {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

const calls: MockCall[] = [];

/** 构造一个模拟平台 API 的 fetch。 */
function installMockFetch(options: { uploadFileInfo?: string } = {}) {
  const uploadFileInfo = options.uploadFileInfo ?? "FILE_INFO_TOKEN";
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    let body: Record<string, unknown> = {};
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = {};
      }
    }
    calls.push({ url, method, body });

    if (url.includes("/app/getAppAccessToken")) {
      return jsonResponse({ access_token: "mock-token", expires_in: 7200 });
    }
    if (url.endsWith("/users/@me")) {
      return jsonResponse({ id: "bot", username: "机器人" });
    }
    if (url.includes("/files")) {
      return jsonResponse({ file_uuid: "uuid-1", file_info: uploadFileInfo, ttl: 3600 });
    }
    if (url.includes("/upload_prepare")) {
      return jsonResponse({
        upload_id: "up-1",
        block_size: 1024,
        parts: [{ index: 1, presigned_url: "https://cos.example.com/part1" }],
        concurrency: 1,
      });
    }
    if (url.includes("/upload_part_finish")) {
      return jsonResponse({});
    }
    return jsonResponse({ id: "sent-1", timestamp: 1750000000 });
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeWebhookBody(eventType: string, data: Record<string, unknown>) {
  const raw = JSON.stringify({ op: 0, t: eventType, d: data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  return { body: Buffer.from(raw), headers: { "x-signature-timestamp": timestamp, "x-signature-ed25519": signBody(timestamp, raw) } };
}

function groupMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "m1",
    content: "<@!bot> 你好",
    group_openid: "g1",
    author: { member_openid: "u1", username: "小明" },
    timestamp: "1750000000",
    mentions: [{ id: "bot", username: "机器人" }],
    ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  installMockFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Bot 端到端", () => {
  it("Webhook 收到群消息后触发订阅回调", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const received: MessageEvent[] = [];
    bot.on("message.group.at", (msg) => void received.push(msg));

    const response = await bot.handleWebhook(makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage()));

    expect(response.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0].group_id).toBe("g1");
    expect(received[0].sender.user_id).toBe("u1");
  });

  it("父级事件名同样能收到细分事件", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const group: MessageEvent[] = [];
    const all: MessageEvent[] = [];
    bot.on("message.group", (msg) => void group.push(msg));
    bot.on("message", (msg) => void all.push(msg));

    await bot.handleWebhook(makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage()));

    expect(group).toHaveLength(1);
    expect(all).toHaveLength(1);
  });

  it("不同场景的事件互不串扰", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const c2c: MessageEvent[] = [];
    bot.on("message.private.friend", (msg) => void c2c.push(msg));

    await bot.handleWebhook(makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage()));
    expect(c2c).toHaveLength(0);

    await bot.handleWebhook(
      makeWebhookBody("C2C_MESSAGE_CREATE", { id: "m2", content: "私聊", author: { user_openid: "u2" } }),
    );
    expect(c2c).toHaveLength(1);
  });

  it("回复消息时携带 msg_id 与 msg_seq", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.on("message.group.at", async (msg) => {
      await bot.sendMessage({
        scope: "group",
        targetId: msg.group_id!,
        message: segment.text("收到"),
        source: { id: msg.id },
      });
    });

    await bot.handleWebhook(makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage()));

    const send = calls.find((call) => call.url.includes("/v2/groups/g1/messages"));
    expect(send).toBeDefined();
    expect(send!.body.msg_id).toBe("m1");
    expect(send!.body.content).toBe("收到");
    expect(typeof send!.body.msg_seq).toBe("number");
  });

  it("markdownSupport 开启后文本走 markdown 字段", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET, markdownSupport: true });
    bot.on("message.private.friend", async (msg) => {
      await bot.sendMessage({
        scope: "c2c",
        targetId: msg.sender.user_id,
        message: segment.text("# 标题"),
        source: { id: msg.id },
      });
    });

    await bot.handleWebhook(
      makeWebhookBody("C2C_MESSAGE_CREATE", { id: "m9", content: "hi", author: { user_openid: "u9" } }),
    );

    const send = calls.find((call) => call.url.includes("/v2/users/u9/messages"));
    expect(send!.body.markdown).toEqual({ content: "# 标题" });
    expect(send!.body.msg_type).toBe(2);
  });

  it("图片消息先上传再发送", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.on("message.private.friend", async (msg) => {
      await bot.sendMessage({
        scope: "c2c",
        targetId: msg.sender.user_id,
        message: segment.image(Buffer.from("fake-image-bytes")),
        source: { id: msg.id },
      });
    });

    await bot.handleWebhook(
      makeWebhookBody("C2C_MESSAGE_CREATE", { id: "m10", content: "", author: { user_openid: "u10" } }),
    );

    const upload = calls.find((call) => call.url.includes("/v2/users/u10/files"));
    expect(upload).toBeDefined();
    expect(upload!.body.file_type).toBe(MediaFileType.IMAGE);
    expect(typeof upload!.body.file_data).toBe("string");

    const send = calls.find((call) => call.url.includes("/v2/users/u10/messages"));
    expect(send!.body.media).toEqual({ file_info: "FILE_INFO_TOKEN" });
    expect(send!.body.msg_type).toBe(7);
  });

  it("互动事件触发 interaction 回调并可应答", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const seen: string[] = [];
    bot.on("interaction", async (ctx) => {
      seen.push(ctx.event.button_id ?? "");
      await ctx.reply(0);
    });

    await bot.handleWebhook(
      makeWebhookBody("INTERACTION_CREATE", {
        id: "i1",
        scene: "group",
        group_openid: "g1",
        group_member_openid: "u1",
        data: { resolved: { button_id: "b1" } },
      }),
    );

    expect(seen).toEqual(["b1"]);
    const ack = calls.find((call) => call.url.includes("/interactions/i1"));
    expect(ack).toBeDefined();
    expect(ack!.method).toBe("PUT");
  });

  it("未知事件透传到 raw_event", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const raw: string[] = [];
    bot.on("raw_event", (ctx) => void raw.push(ctx.eventType));

    await bot.handleWebhook(makeWebhookBody("SOME_NEW_EVENT", { a: 1 }));
    expect(raw).toEqual(["SOME_NEW_EVENT"]);
  });
});

describe("全量消息模式", () => {
  const BOT_OPENID = "844071DD4C60EE47FF7DF938F3675D81";

  const fullModeAt = (overrides: Record<string, unknown> = {}) => ({
    id: "fm1",
    content: `<@${BOT_OPENID}> 我艾特你一下。`,
    group_openid: "g1",
    timestamp: "1750000000",
    author: { member_openid: "u1", username: "小明", bot: false },
    mentions: [{ id: BOT_OPENID, username: "本地测试bot", bot: true, is_you: true }],
    ...overrides,
  });

  it("被 @ 的消息各层级监听器只触发一次", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const at: MessageEvent[] = [];
    const group: MessageEvent[] = [];
    const all: MessageEvent[] = [];
    bot.on("message.group.at", (msg) => void at.push(msg));
    bot.on("message.group", (msg) => void group.push(msg));
    bot.on("message", (msg) => void all.push(msg));

    await bot.handleWebhook(makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt()));

    expect(at).toHaveLength(1);
    expect(group).toHaveLength(1);
    expect(all).toHaveLength(1);
    expect(at[0].mentioned_me).toBe(true);
    expect(at[0].plain_text).toBe("我艾特你一下。");
  });

  it("普通群消息只入 message.group", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    const at: MessageEvent[] = [];
    const group: MessageEvent[] = [];
    bot.on("message.group.at", (msg) => void at.push(msg));
    bot.on("message.group", (msg) => void group.push(msg));

    await bot.handleWebhook(
      makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: "fm2", content: "随便聊聊", mentions: [] })),
    );

    expect(at).toHaveLength(0);
    expect(group).toHaveLength(1);
    expect(group[0].sub_type).toBe("normal");
  });

  it("skipBotAuthor 过滤机器人作者的消息", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(messageFilter({ skipBotAuthor: true }));
    const received: MessageEvent[] = [];
    bot.on("message.group", (msg) => void received.push(msg));

    await bot.handleWebhook(
      makeWebhookBody(
        "GROUP_MESSAGE_CREATE",
        fullModeAt({
          id: "fm3",
          content: "机器人回复",
          mentions: [],
          author: { member_openid: BOT_OPENID, username: "本地测试bot", bot: true },
        }),
      ),
    );
    expect(received).toHaveLength(0);

    await bot.handleWebhook(makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: "fm4" })));
    expect(received).toHaveLength(1);
  });

  it("mentionGate 认全量模式的 is_you 标记", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(mentionGate({ requireMentionInGroup: true }));
    const received: MessageEvent[] = [];
    bot.on("message.group", (msg) => void received.push(msg));

    await bot.handleWebhook(
      makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: "fm5", content: "普通聊天", mentions: [] })),
    );
    expect(received).toHaveLength(0);

    await bot.handleWebhook(makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: "fm6" })));
    expect(received).toHaveLength(1);
  });

  it("rateLimiter 的 appliesTo 放行只入库的消息", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(
      rateLimiter({
        perUser: { limit: 2, windowMs: 60_000 },
        appliesTo: (ctx) => ctx.message.sub_type === "at",
      }),
    );
    const normal: MessageEvent[] = [];
    const at: MessageEvent[] = [];
    bot.on("message.group", (msg) => void (msg.sub_type === "at" ? at : normal).push(msg));

    for (let i = 0; i < 5; i++) {
      await bot.handleWebhook(
        makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: `n${i}`, content: `闲聊${i}`, mentions: [] })),
      );
    }
    expect(normal).toHaveLength(5);

    for (let i = 0; i < 3; i++) {
      await bot.handleWebhook(makeWebhookBody("GROUP_MESSAGE_CREATE", fullModeAt({ id: `a${i}` })));
    }
    expect(at).toHaveLength(2);
  });

  it("selfId 拉取失败时负缓存，不逐条重试", async () => {
    const mock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("getAppAccessToken")) return jsonResponse({ access_token: "t", expires_in: 7200 });
      if (url.endsWith("/users/@me")) return jsonResponse({ error: "boom" }, 500);
      return jsonResponse({ id: "sent-1" });
    });
    vi.stubGlobal("fetch", mock);

    const bot = new Bot({ appid: APPID, secret: SECRET });
    const received: MessageEvent[] = [];
    bot.on("message.private.friend", (msg) => void received.push(msg));

    for (let i = 0; i < 3; i++) {
      await bot.handleWebhook(
        makeWebhookBody("C2C_MESSAGE_CREATE", { id: `nb${i}`, content: "hi", author: { user_openid: "u1" } }),
      );
    }

    expect(received).toHaveLength(3);
    const selfInfoCalls = mock.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url;
      return url.endsWith("/users/@me");
    });
    expect(selfInfoCalls).toHaveLength(1);
  });
});

describe("中间件", () => {
  it("mentionGate 拦截未 @ 机器人的群消息", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(mentionGate({ requireMentionInGroup: true }));
    const received: MessageEvent[] = [];
    bot.on("message.group", (msg) => void received.push(msg));

    await bot.handleWebhook(
      makeWebhookBody("GROUP_MESSAGE_CREATE", groupMessage({ content: "普通聊天", mentions: [] })),
    );
    expect(received).toHaveLength(0);

    await bot.handleWebhook(makeWebhookBody("GROUP_MESSAGE_CREATE", groupMessage({ id: "m-mentioned" })));
    expect(received).toHaveLength(1);
  });

  it("messageFilter 去重同一消息", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(messageFilter({ dedupWindowMs: 10_000 }));
    const received: MessageEvent[] = [];
    bot.on("message.group.at", (msg) => void received.push(msg));

    const body = makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage());
    await bot.handleWebhook(body);
    await bot.handleWebhook(body);

    expect(received).toHaveLength(1);
  });

  it("contentSanitizer 移除 @ 机器人", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(contentSanitizer({ stripBotMention: true, selfIds: ["bot"] }));
    let text = "";
    bot.on("message.group.at", (msg) => {
      text = msg.plain_text;
    });

    await bot.handleWebhook(makeWebhookBody("GROUP_AT_MESSAGE_CREATE", groupMessage()));
    expect(text).toBe("你好");
  });

  it("rateLimiter 超限后短路", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(rateLimiter({ perUser: { limit: 2, windowMs: 60_000 } }));
    const received: MessageEvent[] = [];
    bot.on("message.private.friend", (msg) => void received.push(msg));

    for (let i = 0; i < 4; i++) {
      await bot.handleWebhook(
        makeWebhookBody("C2C_MESSAGE_CREATE", {
          id: `m${i}`,
          content: "hi",
          author: { user_openid: "u1" },
        }),
      );
    }

    expect(received).toHaveLength(2);
  });

  it("errorHandler 捕获异常并兜底回复", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(errorHandler({ reply: "出错了" }));
    bot.on("message.private.friend", async () => {
      throw new Error("boom");
    });

    await bot.handleWebhook(
      makeWebhookBody("C2C_MESSAGE_CREATE", { id: "e1", content: "hi", author: { user_openid: "u77" } }),
    );

    const send = calls.find((call) => call.url.includes("/v2/users/u77/messages"));
    expect(send).toBeDefined();
    expect(send!.body.content).toBe("出错了");
  });

  it("自定义中间件可改写消息", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    bot.use(async (ctx, next) => {
      ctx.message.plain_text = `[改写] ${ctx.message.plain_text}`;
      ctx.state.flag = true;
      await next();
    });

    let seen = "";
    bot.on("message.private.friend", (msg) => {
      seen = msg.plain_text;
    });

    await bot.handleWebhook(
      makeWebhookBody("C2C_MESSAGE_CREATE", { id: "x1", content: "原始", author: { user_openid: "u1" } }),
    );

    expect(seen).toBe("[改写] 原始");
  });
});

describe("实体与发送 API", () => {
  it("bot.user(...).send 走单聊路径", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.user("u100").send(segment.text("主动消息"));

    const send = calls.find((call) => call.url.includes("/v2/users/u100/messages"));
    expect(send).toBeDefined();
    expect(send!.body.content).toBe("主动消息");
    expect(send!.body.msg_id).toBeUndefined();
  });

  it("bot.group(...).send 走群聊路径", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.group("g100").send([segment.reply("m0"), segment.text("带引用")]);

    const send = calls.find((call) => call.url.includes("/v2/groups/g100/messages"));
    expect(send!.body.msg_id).toBe("m0");
    expect(send!.body.content).toBe("带引用");
  });

  it("bot.channel(...).send 走频道路径", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.channel("c100").send(segment.text("频道消息"));

    const send = calls.find((call) => call.url.includes("/channels/c100/messages"));
    expect(send).toBeDefined();
    expect(send!.body.content).toBe("频道消息");
  });

  it("recallMessage 发送 DELETE", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.recallMessage("group", "g1", "m1");

    const call = calls.find((item) => item.method === "DELETE");
    expect(call).toBeDefined();
    expect(call!.url).toContain("/v2/groups/g1/messages/m1");
  });

  it("sendTyping 发送输入状态", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.sendTyping("u1", { msgId: "m1", durationSec: 30 });

    const call = calls.find((item) => item.url.includes("/v2/users/u1/messages"));
    expect(call!.body.msg_type).toBe(6);
    expect(call!.body.input_notify).toEqual({ input_type: 1, input_second: 30 });
  });

  it("refreshToken 会重新获取 token", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.refreshToken();
    await bot.refreshToken();

    const tokenCalls = calls.filter((call) => call.url.includes("getAppAccessToken"));
    expect(tokenCalls.length).toBe(2);
  });

  it("token 命中缓存时不重复请求", async () => {
    const bot = new Bot({ appid: APPID, secret: SECRET });
    await bot.user("u1").send(segment.text("a"));
    await bot.user("u1").send(segment.text("b"));

    const tokenCalls = calls.filter((call) => call.url.includes("getAppAccessToken"));
    expect(tokenCalls.length).toBe(1);
  });
});
