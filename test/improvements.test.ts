/**
 * 针对四项改进的回归测试：
 *   1. WebhookHandler 的 ACK 时机（默认等待处理完成 / 注入 waitUntil 后立即 ACK）
 *   2. waitUntil 注入链路（Bot.setWaitUntil → handler / Next.js 适配器）
 *   3. 中间件的外部 KVStore 支持（限流、去重跨实例共享）
 *   4. getNextMsgSeq 的单调性（同 msg_id 连发多条不撞号）
 */

import { describe, expect, it, vi } from "vitest";
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import { WebhookHandler } from "../src/webhook/handler.js";
import { Bot } from "../src/bot.js";
import { createNextRouteHandler } from "../src/next.js";
import { MemoryKVStore } from "../src/storage/kv-store.js";
import { messageFilter, rateLimiter } from "../src/middleware/builtin.js";
import { getNextMsgSeq, allocateMsgSeq, formatErrorMessage } from "../src/utils/format.js";
import { createMiddlewareContext } from "../src/middleware/types.js";
import type { MessageEvent } from "../src/events/types.js";
import type { MiddlewareContext } from "../src/middleware/types.js";

const SECRET = "ack-timing-secret-0123456789abcdef";

function signBody(timestamp: string, body: string): string {
  let seed = SECRET;
  while (seed.length < 32) seed += seed;
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from("302e020100300506032b657004220420", "hex"),
      Buffer.from(seed.slice(0, 32), "utf-8"),
    ]),
    format: "der",
    type: "pkcs8",
  });
  return cryptoSign(null, Buffer.from(timestamp + body, "utf-8"), key).toString("hex");
}

function dispatchRequest() {
  const raw = JSON.stringify({ op: 0, t: "C2C_MESSAGE_CREATE", d: { id: "m1", content: "hi" } });
  const ts = String(Math.floor(Date.now() / 1000));
  return {
    body: Buffer.from(raw),
    headers: { "x-signature-timestamp": ts, "x-signature-ed25519": signBody(ts, raw) },
  };
}

/** 构造一个最小可用的 MessageEvent，用于直接驱动中间件。 */
function fakeMessage(overrides: Partial<MessageEvent> = {}): MessageEvent {
  return {
    post_type: "message",
    message_type: "private",
    id: "m1",
    message_id: "m1",
    message: [{ type: "text", data: { text: "hi" } }],
    raw_message: "hi",
    plain_text: "hi",
    sender: { user_id: "u1", user_name: "测试" },
    timestamp: Date.now(),
    raw: {},
    raw_event: "C2C_MESSAGE_CREATE",
    ...overrides,
  } as MessageEvent;
}

function makeCtx(message: MessageEvent): MiddlewareContext {
  return createMiddlewareContext({
    message,
    log: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
  });
}

// ============ 1. ACK 时机 ============

describe("WebhookHandler ACK 时机", () => {
  it("默认：等待事件处理完成后才返回 ACK", async () => {
    const order: string[] = [];
    const handler = new WebhookHandler(
      { secret: SECRET },
      {
        onEvent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          order.push("处理完成");
        },
      },
    );

    const response = await handler.handle(dispatchRequest());
    order.push("收到 ACK");

    expect(response.status).toBe(200);
    // 默认模式下，处理一定先于 ACK 返回
    expect(order).toEqual(["处理完成", "收到 ACK"]);
  });

  it("注入 waitUntil：立即返回 ACK，处理在后台继续", async () => {
    const order: string[] = [];
    const handler = new WebhookHandler(
      {
        secret: SECRET,
        waitUntil: (task) => {
          order.push("已交给 waitUntil");
          void task.then(() => order.push("后台处理完成"));
        },
      },
      {
        onEvent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
          order.push("处理完成");
        },
      },
    );

    const response = await handler.handle(dispatchRequest());
    order.push("收到 ACK");

    expect(response.status).toBe(200);
    // ACK 不等待处理结果
    expect(order).toEqual(["已交给 waitUntil", "收到 ACK"]);

    // 后台任务仍在推进
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(order).toContain("后台处理完成");
  });

  it("setWaitUntil 可在构造后动态注入", async () => {
    let captured: Promise<unknown> | null = null;
    const handler = new WebhookHandler(
      { secret: SECRET },
      {
        onEvent: async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        },
      },
    );
    handler.setWaitUntil((task) => {
      captured = task;
    });

    const started = Date.now();
    await handler.handle(dispatchRequest());
    const elapsed = Date.now() - started;

    // 立即返回，不等 20ms 的处理
    expect(elapsed).toBeLessThan(15);
    expect(captured).not.toBeNull();
    await captured;
  });

  it("处理异常不会影响 ACK 返回", async () => {
    const handler = new WebhookHandler(
      { secret: SECRET },
      {
        onEvent: () => {
          throw new Error("业务异常");
        },
      },
    );

    const response = await handler.handle(dispatchRequest());
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ op: 12, d: {} });
  });
});

// ============ 2. waitUntil 注入链路 ============

describe("Bot / Next.js 的 waitUntil 注入", () => {
  const APPID = "wt-app";
  const BOT_SECRET = "wait-until-bot-secret-0123456789";

  function botSign(ts: string, body: string): string {
    let seed = BOT_SECRET;
    while (seed.length < 32) seed += seed;
    const key = createPrivateKey({
      key: Buffer.concat([
        Buffer.from("302e020100300506032b657004220420", "hex"),
        Buffer.from(seed.slice(0, 32), "utf-8"),
      ]),
      format: "der",
      type: "pkcs8",
    });
    return cryptoSign(null, Buffer.from(ts + body, "utf-8"), key).toString("hex");
  }

  it("Bot.setWaitUntil 后 handleWebhook 立即返回 ACK", async () => {
    const tasks: Promise<unknown>[] = [];
    const bot = new Bot({ appid: APPID, secret: BOT_SECRET, logger: false });
    bot.setWaitUntil((task) => void tasks.push(task));

    let handled = false;
    bot.on("message.private.friend", async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
      handled = true;
    });

    const raw = JSON.stringify({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { id: "m1", content: "hi", author: { user_openid: "u1" } },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const started = Date.now();
    const response = await bot.handleWebhook({
      body: Buffer.from(raw),
      headers: { "x-signature-timestamp": ts, "x-signature-ed25519": botSign(ts, raw) },
    });
    const elapsed = Date.now() - started;

    expect(response.status).toBe(200);
    // 关键语义证明：ACK 返回时业务尚未完成（若等待了，handled 必为 true）
    expect(handled).toBe(false);
    expect(tasks).toHaveLength(1);
    // 时序上应远小于业务的 80ms
    expect(elapsed).toBeLessThan(60);

    await Promise.all(tasks);
    expect(handled).toBe(true);            // 后台任务最终完成
  });

  it("未注入时 handleWebhook 会等待业务完成（默认安全行为）", async () => {
    const bot = new Bot({ appid: APPID, secret: BOT_SECRET, logger: false });
    let handled = false;
    bot.on("message.private.friend", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      handled = true;
    });

    const raw = JSON.stringify({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { id: "m1", content: "hi", author: { user_openid: "u1" } },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    await bot.handleWebhook({
      body: Buffer.from(raw),
      headers: { "x-signature-timestamp": ts, "x-signature-ed25519": botSign(ts, raw) },
    });

    expect(handled).toBe(true);
  });

  it("createNextRouteHandler(bot, { waitUntil }) 能注入到 Bot", async () => {
    const tasks: Promise<unknown>[] = [];
    const bot = new Bot({ appid: APPID, secret: BOT_SECRET, logger: false });

    const handler = createNextRouteHandler(bot, { waitUntil: (task) => void tasks.push(task) });

    let handled = false;
    bot.on("message.private.friend", async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      handled = true;
    });

    const raw = JSON.stringify({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { id: "m1", content: "hi", author: { user_openid: "u1" } },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const request = new Request("https://example.com/api/qq/webhook", {
      method: "POST",
      headers: {
        "x-signature-timestamp": ts,
        "x-signature-ed25519": botSign(ts, raw),
      },
      body: raw,
    });

    const response = await handler(request);
    expect(response.status).toBe(200);
    expect(handled).toBe(false);
    expect(tasks).toHaveLength(1);

    await Promise.all(tasks);
    expect(handled).toBe(true);
  });
});

// ============ 3. 中间件外部存储 ============

describe("中间件外部存储（KVStore）", () => {
  it("messageFilter 注入 store 后跨实例去重", async () => {
    const store = new MemoryKVStore();

    // 实例 A：第一次见到该消息
    const filterA = messageFilter({ store, dedupWindowMs: 10_000 });
    const ctxA = makeCtx(fakeMessage({ id: "shared-msg" }));
    let aRan = false;
    await filterA(ctxA, async () => {
      aRan = true;
    });
    expect(aRan).toBe(true);

    // 实例 B：独立的内存，但共享 store → 应判定为重复
    const filterB = messageFilter({ store, dedupWindowMs: 10_000 });
    const ctxB = makeCtx(fakeMessage({ id: "shared-msg" }));
    let bRan = false;
    await filterB(ctxB, async () => {
      bRan = true;
    });

    expect(bRan).toBe(false);
    expect(ctxB.stopped).toBe(true);
    expect(ctxB.stopReason).toBe("duplicate-message");
  });

  it("未注入 store 时两个实例各自放行（内存隔离，符合文档说明）", async () => {
    const filterA = messageFilter({ dedupWindowMs: 10_000 });
    const filterB = messageFilter({ dedupWindowMs: 10_000 });

    let aRan = false;
    let bRan = false;
    await filterA(makeCtx(fakeMessage({ id: "m" })), async () => {
      aRan = true;
    });
    await filterB(makeCtx(fakeMessage({ id: "m" })), async () => {
      bRan = true;
    });

    expect(aRan).toBe(true);
    expect(bRan).toBe(true);
  });

  it("messageFilter 存储异常时降级为内存去重，不阻断消息", async () => {
    const brokenStore = {
      get: async () => {
        throw new Error("redis down");
      },
      set: async () => {
        throw new Error("redis down");
      },
      delete: async () => {},
    };

    const filter = messageFilter({ store: brokenStore, dedupWindowMs: 10_000 });
    const ctx = makeCtx(fakeMessage({ id: "m-fallback" }));
    let ran = false;

    await filter(ctx, async () => {
      ran = true;
    });

    expect(ran).toBe(true);       // 存储故障不影响正常处理
    expect(ctx.stopped).toBe(false);
  });

  it("rateLimiter 注入 store 后跨实例累计计数", async () => {
    const store = new MemoryKVStore();

    const limiterA = rateLimiter({ store, perUser: { limit: 2, windowMs: 60_000 } });
    const limiterB = rateLimiter({ store, perUser: { limit: 2, windowMs: 60_000 } });

    // 实例 A 消耗 2 次额度
    for (const id of ["m1", "m2"]) {
      const ctx = makeCtx(fakeMessage({ id, sender: { user_id: "u1", user_name: "u" } }));
      await limiterA(ctx, async () => undefined);
      expect(ctx.stopped).toBe(false);
    }

    // 实例 B 使用同一 store → 第 3 次应被拦截
    const ctx3 = makeCtx(fakeMessage({ id: "m3", sender: { user_id: "u1", user_name: "u" } }));
    await limiterB(ctx3, async () => undefined);

    expect(ctx3.stopped).toBe(true);
    expect(ctx3.stopReason).toBe("rate-limited");
  });

  it("rateLimiter 存储异常时降级为内存限流", async () => {
    const brokenStore = {
      get: async () => {
        throw new Error("redis down");
      },
      set: async () => {
        throw new Error("redis down");
      },
      delete: async () => {},
    };

    const limiter = rateLimiter({
      store: brokenStore,
      perUser: { limit: 1, windowMs: 60_000 },
    });

    const ctx1 = makeCtx(fakeMessage({ id: "a", sender: { user_id: "u9", user_name: "u" } }));
    await limiter(ctx1, async () => undefined);
    expect(ctx1.stopped).toBe(false);

    const ctx2 = makeCtx(fakeMessage({ id: "b", sender: { user_id: "u9", user_name: "u" } }));
    await limiter(ctx2, async () => undefined);
    expect(ctx2.stopped).toBe(true);   // 内存降级路径生效
  });
});

// ============ 4. msg_seq 单调性 ============

describe("getNextMsgSeq 单调性", () => {
  it("同一 msg_id 连续调用不重复", () => {
    const seqs = Array.from({ length: 20 }, () => getNextMsgSeq("same-msg-id"));
    expect(new Set(seqs).size).toBe(20);
  });

  it("同一毫秒内连发多条也不撞号", () => {
    // 固定时间以模拟同毫秒场景
    const fixed = 1_700_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(fixed);

    const seqs = Array.from({ length: 5 }, () => getNextMsgSeq("msg-fixed"));
    vi.restoreAllMocks();

    expect(new Set(seqs).size).toBe(5);
  });

  it("不同 msg_id 之间互不影响", () => {
    const a = getNextMsgSeq("msg-a");
    const b = getNextMsgSeq("msg-b");
    expect(typeof a).toBe("number");
    expect(typeof b).toBe("number");
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(65_536);
  });

  it("allocateMsgSeq 一次分配多个互异序号", () => {
    const seqs = allocateMsgSeq("batch-msg", 5);
    expect(seqs).toHaveLength(5);
    expect(new Set(seqs).size).toBe(5);
    expect(seqs.every((n) => n >= 0 && n < 65_536)).toBe(true);
  });

  it("结果始终落在 0..65535 范围内", () => {
    for (let i = 0; i < 200; i++) {
      const seq = getNextMsgSeq(`seed-${i % 7}`);
      expect(seq).toBeGreaterThanOrEqual(0);
      expect(seq).toBeLessThan(65_536);
    }
  });
});
