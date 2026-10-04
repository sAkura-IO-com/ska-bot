/**
 * Webhook 处理核心。
 *
 * 与 HTTP 框架无关：接收「原始请求体 + 请求头」，返回「状态码 + 响应体」。
 * 因此可以同时用于 Next.js Route Handler、node:http、Express、Koa、
 * 云函数（阿里云 FC / 腾讯云 SCF）等任意运行时。
 *
 * 平台交互约定：
 *   - op:13 回调地址校验 → 回 `{ plain_token, signature }`
 *   - op:0  事件推送     → 回 `{ op: 12, d: {} }`（ACK）
 *
 * 安全约束：
 *   - op:13 与 op:0 共用 Bot Secret 派生的 Ed25519 密钥。op:13 签的是
 *     `event_ts + plain_token`，op:0 验的是 `timestamp + body`。
 *     因此 plain_token / event_ts 必须先通过字符集校验，否则攻击者可以把
 *     伪造的事件 JSON 交给 op:13，拿回的签名直接当成 op:0 使用。
 *   - op:0 额外要求签名时间戳在允许窗口内，并按事件 id / 消息 id 做短 TTL 去重。
 *     重复事件仍回 op:12，只跳过分发，避免平台因非 2xx 而反复重推。
 */

import { OpCode, type DataPacket } from "../constants.js";
import type { Logger } from "../types.js";
import { DEFAULT_REPLAY_CACHE_SIZE, MemoryReplayCache } from "./replay-cache.js";
import { isSafeValidationMaterial, signValidationResponse, verifyWebhookSignature } from "./signature.js";

/** 签名时间戳默认允许偏差：±5 分钟。 */
export const DEFAULT_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * 事件去重默认 TTL：10 分钟。
 * 未显式配置时，若时间戳窗口更长，会自动加长到不少于该窗口。
 */
export const DEFAULT_REPLAY_TTL_MS = 10 * 60 * 1000;

/**
 * 自定义去重。
 *
 * @returns `true` 表示第一次见到该键（应分发），`false` 表示重复（跳过分发，仍回 ACK）。
 * 实现需要自己遵守 `ttlMs`，并保证并发下的原子性。抛错时本次请求失败关闭（503），不会分发。
 */
export type RememberEvent = (key: string, ttlMs: number) => boolean | Promise<boolean>;

/** 归一化后的入站 HTTP 请求。 */
export interface WebhookRequest {
  /** 原始请求体（必须是未解析的原始字节，签名校验依赖它）。 */
  body: Buffer | string;
  /** 请求头，键名小写。 */
  headers: Record<string, string | string[] | undefined>;
}

/** 处理器返回的 HTTP 响应。 */
export interface WebhookResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** 事件回调集合。 */
export interface WebhookHandlerCallbacks {
  /** 收到平台推送事件（op:0）时调用。 */
  onEvent?: (packet: DataPacket) => void | Promise<void>;
  /** 日志。 */
  logger?: Logger;
}

export interface WebhookHandlerOptions {
  /** Bot Secret，用于签名校验。 */
  secret: string;
  /** 是否跳过签名校验（仅用于本地调试，生产环境务必保持 false）。同时跳过时间戳新鲜度检查。 */
  skipVerify?: boolean;
  /** 回调地址校验通过时触发。 */
  onValidation?: () => void;
  /**
   * 可选：运行时提供的后台任务续命能力。
   *
   * **不传（默认）**：先 await 完成事件处理，再返回 ACK。
   * 这是 Serverless 下最可靠的模式 —— Vercel / Lambda 会在响应返回后
   * 冻结函数，未 await 的异步工作会直接丢失。
   *
   * **传入**：立即返回 ACK，事件处理交给 `waitUntil` 保活。
   * 适合处理耗时较长（如大模型推理）的场景，避免平台等待超时后重推事件。
   *
   * 典型来源：
   * - `import { waitUntil } from "@vercel/functions"`
   * - `import { after } from "next/server"` → `(task) => after(() => task)`
   */
  waitUntil?: (task: Promise<unknown>) => void;
  /**
   * `op:0` 签名时间戳（`X-Signature-Timestamp`）允许的偏差，单位毫秒。
   * 默认 {@link DEFAULT_TIMESTAMP_TOLERANCE_MS}（±5 分钟）。
   * 传 `false` 或 `0` 关闭。`skipVerify: true` 时此项不生效。
   */
  timestampToleranceMs?: number | false;
  /**
   * 事件去重 TTL，单位毫秒。重复的事件 id（没有则用「事件类型:消息 id」）在窗口内不再分发，
   * 仍返回与正常事件相同的 `op:12` ACK（平台拿不到 2xx 会重推）。
   * 默认 {@link DEFAULT_REPLAY_TTL_MS}，且不会短于 `timestampToleranceMs`。
   * 传 `false` 或 `0` 关闭。
   */
  replayTtlMs?: number | false;
  /** 内置 LRU 的最大条目数。默认 {@link DEFAULT_REPLAY_CACHE_SIZE}。 */
  replayCacheSize?: number;
  /**
   * 替换内置 LRU 的去重钩子。返回 `true` 表示首次出现。
   * 进程内缓存不能跨实例，多副本部署应注入共享存储实现。
   */
  rememberEvent?: RememberEvent;
}

/** 读取请求头（兼容数组形式）。 */
export function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      const value = headers[key];
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

function jsonResponse(status: number, payload: unknown): WebhookResponse {
  return {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  };
}

/** 平台要求的事件回包。重复投递也用这份正文，避免被当成失败重推。 */
function ackResponse(): WebhookResponse {
  return jsonResponse(200, { op: OpCode.HTTP_CALLBACK_ACK, d: {} });
}

/**
 * 把签名头里的时间戳换成毫秒。
 * 13 位及以上视为毫秒，否则视为秒（官方示例是 10 位秒级时间戳）。
 */
export function parseSignatureTimeMs(timestamp: string): number | null {
  if (!/^\d{1,16}$/.test(timestamp)) return null;
  const value = Number(timestamp);
  if (!Number.isSafeInteger(value)) return null;
  return timestamp.length >= 13 ? value : value * 1000;
}

/**
 * 去重键：优先事件 id（`payload.id`）。
 * 没有事件 id 时退回 `事件类型:消息 id`（`d.id`，否则 `d.message_id`），
 * 这样不同类型共用同一个 `d.id` 不会被当成同一次投递。
 * 两者都没有时返回 undefined，调用方只靠时间戳窗口挡重放。
 */
export function webhookReplayKey(packet: DataPacket): string | undefined {
  if (typeof packet.id === "string" && packet.id.length > 0) return `event:${packet.id}`;
  const data = packet.d;
  if (!data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  const eventType = typeof packet.t === "string" ? packet.t : "";
  if (typeof record.id === "string" && record.id.length > 0) {
    return `message:${eventType}:${record.id}`;
  }
  if (typeof record.message_id === "string" && record.message_id.length > 0) {
    return `message:${eventType}:${record.message_id}`;
  }
  return undefined;
}

function resolveDuration(
  value: number | false | undefined,
  fallback: number,
  name: string,
): number | false {
  if (value === undefined) return fallback;
  if (value === false || value === 0) return false;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`WebhookHandler: ${name} 必须是非负数字，或 false / 0（关闭）`);
  }
  return value;
}

function readValidationFields(data: unknown): { plainToken?: string; eventTs?: string } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const record = data as Record<string, unknown>;
  const plainToken = typeof record.plain_token === "string" ? record.plain_token : undefined;
  let eventTs: string | undefined;
  if (typeof record.event_ts === "string") {
    eventTs = record.event_ts;
  } else if (
    typeof record.event_ts === "number" &&
    Number.isSafeInteger(record.event_ts) &&
    record.event_ts >= 0
  ) {
    eventTs = String(record.event_ts);
  }
  return { plainToken, eventTs };
}

/**
 * Webhook 处理器。
 *
 * 验签本身不依赖会话。去重默认记在进程内 LRU（短 TTL）；
 * 多实例要共享去重结果时注入 `rememberEvent`。
 */
export class WebhookHandler {
  private readonly secret: string;
  private readonly skipVerify: boolean;
  private readonly onValidation?: () => void;
  private waitUntil?: (task: Promise<unknown>) => void;
  private readonly callbacks: WebhookHandlerCallbacks;
  private readonly logger?: Logger;
  private readonly timestampToleranceMs: number | false;
  private readonly replayTtlMs: number | false;
  private readonly replayCache: MemoryReplayCache;
  private readonly rememberEvent?: RememberEvent;

  constructor(options: WebhookHandlerOptions, callbacks: WebhookHandlerCallbacks = {}) {
    this.secret = options.secret;
    this.skipVerify = options.skipVerify === true;
    this.onValidation = options.onValidation;
    this.waitUntil = options.waitUntil;
    this.callbacks = callbacks;
    this.logger = callbacks.logger;
    this.rememberEvent = options.rememberEvent;

    this.timestampToleranceMs = resolveDuration(
      options.timestampToleranceMs,
      DEFAULT_TIMESTAMP_TOLERANCE_MS,
      "timestampToleranceMs",
    );

    if (options.replayTtlMs === undefined) {
      this.replayTtlMs =
        this.timestampToleranceMs === false
          ? DEFAULT_REPLAY_TTL_MS
          : Math.max(DEFAULT_REPLAY_TTL_MS, this.timestampToleranceMs);
    } else {
      this.replayTtlMs = resolveDuration(options.replayTtlMs, DEFAULT_REPLAY_TTL_MS, "replayTtlMs");
    }

    if (
      options.replayCacheSize !== undefined &&
      (!Number.isInteger(options.replayCacheSize) || options.replayCacheSize < 1)
    ) {
      throw new Error("WebhookHandler: replayCacheSize 必须是正整数");
    }
    this.replayCache = new MemoryReplayCache(options.replayCacheSize ?? DEFAULT_REPLAY_CACHE_SIZE);
  }

  /** 运行时注入 / 替换后台任务续命能力（见 {@link WebhookHandlerOptions.waitUntil}）。 */
  setWaitUntil(fn: (task: Promise<unknown>) => void): void {
    this.waitUntil = fn;
  }

  /**
   * 处理一次回调请求。
   *
   * ACK 时机由 `waitUntil` 决定：
   *   - **未提供**（默认）：`await` 事件处理完成后再返回 ACK。
   *     逻辑简单、无丢失风险，适合快速响应的业务。
   *   - **已提供**：立即返回 ACK，事件处理交给 `waitUntil` 保活。
   *     适合慢业务（大模型推理等），避免平台等待超时后重推事件。
   *
   * 无论哪种模式，处理过程中的异常都会被捕获并记录，不影响 ACK 返回。
   */
  async handle(request: WebhookRequest): Promise<WebhookResponse> {
    const rawBody = typeof request.body === "string" ? request.body : request.body.toString("utf-8");

    let packet: DataPacket;
    try {
      packet = JSON.parse(rawBody) as DataPacket;
    } catch {
      this.logger?.warn?.("[ska-bot:webhook] 请求体不是合法 JSON");
      return jsonResponse(400, { error: "invalid json" });
    }

    if (!packet || typeof packet !== "object" || Array.isArray(packet)) {
      this.logger?.warn?.("[ska-bot:webhook] 请求体不是 JSON 对象");
      return jsonResponse(400, { error: "invalid json" });
    }

    // op:13 —— 回调地址校验。官方示例不带签名头，不能在这里强制验签。
    if (packet.op === OpCode.SIGN_VERIFY) {
      return this.handleValidation(packet, request);
    }

    if (!this.skipVerify) {
      const rejected = this.verifySignedRequest(request);
      if (rejected) return rejected;
    }

    if (packet.op === OpCode.DISPATCH) {
      const duplicate = await this.acknowledgeReplay(packet);
      if (duplicate) return duplicate;

      const task = this.dispatch(packet);
      if (this.waitUntil) {
        // 立即 ACK：处理过程交给运行时保活
        this.waitUntil(task);
      } else {
        // 默认：先处理完再 ACK，保证 Serverless 下不被冻结丢弃
        await task;
      }
    } else {
      this.logger?.debug?.(`[ska-bot:webhook] 忽略未知 opcode: ${packet.op}`);
    }

    return ackResponse();
  }

  /**
   * 处理 op:13 回调地址校验。
   *
   * 文档中的校验请求头只有 `User-Agent` 与 `X-Bot-Appid`，没有签名头
   * （https://bot.q.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html）。
   * 缺省签名头时直接按 plain_token / event_ts 规则应答，避免真实校验失败。
   * 若两个签名头都出现了，则先按 op:0 的规则验签并检查时间戳，失败不回签名。
   */
  private handleValidation(packet: DataPacket, request: WebhookRequest): WebhookResponse {
    const timestamp = readHeader(request.headers, "x-signature-timestamp") ?? "";
    const signature = readHeader(request.headers, "x-signature-ed25519") ?? "";
    if (timestamp || signature) {
      if (!timestamp || !signature) {
        this.logger?.warn?.("[ska-bot:webhook] 回调校验只带了半套签名头");
        return jsonResponse(401, { error: "missing signature" });
      }
      const rejected = this.verifySignedRequest(request);
      if (rejected) return rejected;
    }

    const { plainToken, eventTs } = readValidationFields(packet.d);
    if (!plainToken || !eventTs || !isSafeValidationMaterial(plainToken, eventTs)) {
      this.logger?.warn?.("[ska-bot:webhook] 校验请求的 plain_token 或 event_ts 不符合格式");
      return jsonResponse(400, { error: "invalid validation payload" });
    }

    const payload = signValidationResponse({
      plainToken,
      eventTs,
      botSecret: this.secret,
    });

    this.onValidation?.();
    this.logger?.info?.("[ska-bot:webhook] 回调地址校验完成");
    return jsonResponse(200, payload);
  }

  /** 校验 op:0（以及带签名头的 op:13）的签名与时间戳新鲜度。通过时返回 null。 */
  private verifySignedRequest(request: WebhookRequest): WebhookResponse | null {
    const timestamp = readHeader(request.headers, "x-signature-timestamp") ?? "";
    const signature = readHeader(request.headers, "x-signature-ed25519") ?? "";

    if (!timestamp || !signature) {
      this.logger?.warn?.("[ska-bot:webhook] 缺少签名请求头");
      return jsonResponse(401, { error: "missing signature" });
    }

    const body = typeof request.body === "string" ? Buffer.from(request.body, "utf-8") : request.body;
    const valid = verifyWebhookSignature({
      body,
      timestamp,
      signature,
      botSecret: this.secret,
    });

    if (!valid) {
      this.logger?.warn?.("[ska-bot:webhook] 签名校验失败");
      return jsonResponse(401, { error: "invalid signature" });
    }

    if (this.timestampToleranceMs === false) return null;

    const tsMs = parseSignatureTimeMs(timestamp);
    if (tsMs === null) {
      this.logger?.warn?.("[ska-bot:webhook] 签名时间戳不是有效数字");
      return jsonResponse(401, { error: "invalid timestamp" });
    }

    if (Math.abs(Date.now() - tsMs) > this.timestampToleranceMs) {
      this.logger?.warn?.("[ska-bot:webhook] 签名时间戳超出允许窗口");
      return jsonResponse(401, { error: "stale timestamp" });
    }

    return null;
  }

  /**
   * 命中去重时返回正常 ACK，且不再分发。
   * 应继续分发时返回 null。
   */
  private async acknowledgeReplay(packet: DataPacket): Promise<WebhookResponse | null> {
    if (this.replayTtlMs === false) return null;
    const key = webhookReplayKey(packet);
    if (!key) return null;

    try {
      const first = await this.remember(key, this.replayTtlMs);
      if (!first) {
        this.logger?.debug?.(`[ska-bot:webhook] 跳过重复事件: ${key}`);
        return ackResponse();
      }
    } catch (error) {
      this.logger?.error?.(
        `[ska-bot:webhook] 去重检查失败: ${error instanceof Error ? error.message : String(error)}`,
      );
      return jsonResponse(503, { error: "replay check failed" });
    }

    return null;
  }

  private remember(key: string, ttlMs: number): boolean | Promise<boolean> {
    if (this.rememberEvent) return this.rememberEvent(key, ttlMs);
    return this.replayCache.remember(key, ttlMs);
  }

  /** 分发 op:0 事件。 */
  private async dispatch(packet: DataPacket): Promise<void> {
    if (!this.callbacks.onEvent) return;
    try {
      await this.callbacks.onEvent(packet);
    } catch (error) {
      this.logger?.error?.(
        `[ska-bot:webhook] 事件处理失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
