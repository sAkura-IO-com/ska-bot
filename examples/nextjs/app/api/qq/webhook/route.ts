/**
 * Next.js Route Handler。
 *
 * 路径：app/api/qq/webhook/route.ts
 *
 * 在 QQ 开放平台 → 开发设置 → 消息接收方式中选择「HTTP 回调」，
 * 填写 https://你的域名/api/qq/webhook 即可。
 */

import { createNextRouteHandler } from "ska-bot/next";
import { bot } from "@/lib/bot";

// 必须使用 Node.js 运行时（SDK 依赖 node:crypto 做 Ed25519 验签）
export const runtime = "nodejs";

// 禁止静态化，确保每个回调都真实执行
export const dynamic = "force-dynamic";

export const POST = createNextRouteHandler(bot);

/** 便于部署后自检。 */
export async function GET() {
  return Response.json({ status: "ok", service: "qq-bot-webhook" });
}
