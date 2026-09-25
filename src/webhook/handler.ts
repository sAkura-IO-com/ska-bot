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
 */

import { OpCode, type DataPacket } from "../constants.js";
import type { Logger } from "../types.js";
import { signValidationResponse, verifyWebhookSignature } from "./signature.js";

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
  /** 是否跳过签名校验（仅用于本地调试，生产环境务必保持 false）。 */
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

/**
 * Webhook 处理器。
 *
 * 无状态：任意实例、任意进程都可以处理任意请求，天然适配 Serverless。
 */
export class WebhookHandler {
  private readonly secret: string;
  private readonly skipVerify: boolean;
  private readonly onValidation?: () => void;
  private waitUntil?: (task: Promise<unknown>) => void;
  private readonly callbacks: WebhookHandlerCallbacks;
  private readonly logger?: Logger;

  constructor(options: WebhookHandlerOptions, callbacks: WebhookHandlerCallbacks = {}) {
    this.secret = options.secret;
    this.skipVerify = options.skipVerify === true;
    this.onValidation = options.onValidation;
    this.waitUntil = options.waitUntil;
    this.callbacks = callbacks;
    this.logger = callbacks.logger;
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

    // op:13 —— 回调地址校验（平台下发时未带签名头之外的要求，直接签名回包）
    if (packet.op === OpCode.SIGN_VERIFY) {
      return this.handleValidation(packet);
    }

    if (!this.skipVerify) {
      const timestamp = readHeader(request.headers, "x-signature-timestamp") ?? "";
      const signature = readHeader(request.headers, "x-signature-ed25519") ?? "";

      if (!timestamp || !signature) {
        this.logger?.warn?.("[ska-bot:webhook] 缺少签名请求头");
        return jsonResponse(401, { error: "missing signature" });
      }

      const valid = verifyWebhookSignature({
        body: typeof request.body === "string" ? Buffer.from(request.body, "utf-8") : request.body,
        timestamp,
        signature,
        botSecret: this.secret,
      });

      if (!valid) {
        this.logger?.warn?.("[ska-bot:webhook] 签名校验失败");
        return jsonResponse(401, { error: "invalid signature" });
      }
    }

    if (packet.op === OpCode.DISPATCH) {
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

    // ACK
    return jsonResponse(200, { op: OpCode.HTTP_CALLBACK_ACK, d: {} });
  }

  /** 处理 op:13 回调地址校验。 */
  private handleValidation(packet: DataPacket<{ plain_token?: string; event_ts?: string }>): WebhookResponse {
    const d = packet.d;
    if (!d?.plain_token || !d?.event_ts) {
      this.logger?.warn?.("[ska-bot:webhook] 校验请求缺少 plain_token 或 event_ts");
      return jsonResponse(400, { error: "invalid validation payload" });
    }

    const payload = signValidationResponse({
      plainToken: d.plain_token,
      eventTs: d.event_ts,
      botSecret: this.secret,
    });

    this.onValidation?.();
    this.logger?.info?.("[ska-bot:webhook] 回调地址校验完成");
    return jsonResponse(200, payload);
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
