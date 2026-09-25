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

// ─────────────────────────────────────────────────────────────
// 两种 ACK 模式，二选一：
//
// 【默认】等业务处理完成再返回 ACK。
//   最稳妥：Serverless 在响应返回后冻结函数，未 await 的异步工作会丢失。
//
// export const POST = createNextRouteHandler(bot);
//
// 【注入 waitUntil】立即 ACK，业务交给运行时保活。
//   适合慢业务（大模型推理、多段补发消息、写日志落库）。
// ─────────────────────────────────────────────────────────────

import { waitUntil } from "@vercel/functions";

export const POST = createNextRouteHandler(bot, { waitUntil });

// Next.js 原生方案（无需额外依赖）：
// import { after } from "next/server";
// export const POST = createNextRouteHandler(bot, {
//   waitUntil: (task) => after(() => task),
// });
// 或直接注入到 Bot：
// import { after } from "next/server";
// bot.setWaitUntil((task) => after(() => task));

/** 便于部署后自检。 */
export async function GET() {
  return Response.json({ status: "ok", service: "qq-bot-webhook" });
}
