/**
 * Next.js App Router 适配。
 *
 * 支持两种用法：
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
 * 2) 传入原生 Request，自行返回 Response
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
): Promise<Response> {
  const normalized = await toWebhookRequest(request);
  const result = await bot.handleWebhook(normalized);
  return toResponse(result);
}

/**
 * 创建可直接导出的 Next.js Route Handler。
 *
 * ```ts
 * // app/api/qq/webhook/route.ts
 * import { createNextRouteHandler } from "ska-bot/next";
 * import { bot } from "@/bot";
 *
 * export const runtime = "nodejs";
 * export const dynamic = "force-dynamic";
 * export const POST = createNextRouteHandler(bot);
 * ```
 */
export function createNextRouteHandler(
  bot: WebhookCapable,
): (request: Request) => Promise<Response> {
  return (request: Request) => handleNextRequest(bot, request);
}
