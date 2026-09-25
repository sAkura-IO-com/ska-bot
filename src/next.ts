/**
 * Next.js App Router 适配。
 *
 * 支持三种用法：
 *
 * 1) 直接返回 Route Handler（推荐）
 * ```ts
 * // app/api/qq/webhook/route.ts
 * import { createNextRouteHandler } from "ska-bot/next";
 * import { bot } from "@/bot";
 *
 * export const POST = createNextRouteHandler(bot);
 * export const runtime = "nodejs";
 * ```
 *
 * 2) 注入 `waitUntil`，慢业务先 ACK 再后台处理
 * ```ts
 * import { waitUntil } from "@vercel/functions";
 *
 * export const POST = createNextRouteHandler(bot, { waitUntil });
 * ```
 *
 * 3) 传入原生 Request，自行返回 Response
 * ```ts
 * import { handleNextRequest } from "ska-bot/next";
 *
 * export async function POST(req: Request) {
 *   return handleNextRequest(bot, req);
 * }
 * ```
 */

import type { WebhookRequest, WebhookResponse } from "./webhook/handler.js";
import type { WebhookCapable } from "./webhook/portable.js";

/** 把标准 `Request` 归一化为 SDK 内部请求结构。 */
export async function toWebhookRequest(request: Request): Promise<WebhookRequest> {
  const arrayBuffer = await request.arrayBuffer();
  const headers: Record<string, string | string[] | undefined> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { body: Buffer.from(arrayBuffer), headers };
}

/** 把 SDK 响应结构转换为标准 `Response`。 */
export function toResponse(response: WebhookResponse): Response {
  return new Response(response.body, {
    status: response.status,
    headers: response.headers,
  });
}

/** 可被 `handleWebhook` 二次注入的选项。 */
export interface NextHandlerOptions {
  /**
   * 运行时提供的后台任务续命能力。
   *
   * 传入后，事件处理会在返回 ACK 之后继续进行，不会被 Vercel / Lambda
   * 在响应结束时冻结。适合慢业务（大模型推理、多段补发消息、写日志落库）。
   *
   * ```ts
   * import { waitUntil } from "@vercel/functions";
   * export const POST = createNextRouteHandler(bot, { waitUntil });
   * ```
   *
   * Next.js 原生方案（`next/server` 的 `after`）：
   * ```ts
   * import { after } from "next/server";
   * export const POST = createNextRouteHandler(bot, {
   *   waitUntil: (task) => after(() => task),
   * });
   * ```
   */
  waitUntil?: (task: Promise<unknown>) => void;
}

/** 把 `waitUntil` 注入到实现了该能力的 Bot 上。 */
function applyOptions(bot: WebhookCapable, options?: NextHandlerOptions): WebhookCapable {
  if (!options?.waitUntil) return bot;

  const target = bot as WebhookCapable & {
    setWaitUntil?: (fn: (task: Promise<unknown>) => void) => void;
  };
  if (typeof target.setWaitUntil === "function") {
    target.setWaitUntil(options.waitUntil);
    return bot;
  }

  // 兜底：包一层，直接调用底层 handler 的 waitUntil 选项
  return {
    handleWebhook: (request) => bot.handleWebhook(request),
  };
}

/**
 * 处理一次 Next.js 请求。
 *
 * 注意：必须在 Node.js 运行时使用（依赖 `node:crypto`）：
 * ```ts
 * export const runtime = "nodejs";
 * ```
 */
export async function handleNextRequest(
  bot: WebhookCapable,
  request: Request,
  options?: NextHandlerOptions,
): Promise<Response> {
  const normalized = await toWebhookRequest(request);
  const target = applyOptions(bot, options);
  const result = await target.handleWebhook(normalized);
  return toResponse(result);
}

/**
 * 创建可直接导出的 Next.js Route Handler。
 *
 * ```ts
 * // app/api/qq/webhook/route.ts
 * import { createNextRouteHandler } from "ska-bot/next";
 * import { waitUntil } from "@vercel/functions";
 * import { bot } from "@/bot";
 *
 * export const runtime = "nodejs";
 * export const dynamic = "force-dynamic";
 * export const POST = createNextRouteHandler(bot, { waitUntil });
 * ```
 */
export function createNextRouteHandler(
  bot: WebhookCapable,
  options?: NextHandlerOptions,
): (request: Request) => Promise<Response> {
  // 只在创建时注入一次，避免每个请求重复设置
  const target = applyOptions(bot, options);
  return (request: Request) => handleNextRequest(target, request);
}
