/**
 * Node.js HTTP 适配：内置服务器与 Express / Koa 中间件。
 *
 * 三选一：
 *   - `createNodeServer(bot)`   — 独立进程 / 容器部署
 *   - `expressMiddleware(bot)`  — 挂到已有 Express 应用
 *   - `koaMiddleware(bot)`      — 挂到已有 Koa 应用
 */

import * as http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebhookRequest } from "./webhook/handler.js";
import type { WebhookCapable } from "./webhook/portable.js";

/** 把 node:http IncomingMessage 归一化为 SDK 请求结构。 */
export function toWebhookRequest(req: IncomingMessage): Promise<WebhookRequest> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const headers: Record<string, string | string[] | undefined> = {};
      for (const [key, value] of Object.entries(req.headers)) {
        headers[key.toLowerCase()] = value;
      }
      resolve({ body: Buffer.concat(chunks), headers });
    });
    req.on("error", reject);
  });
}

export interface NodeServerOptions {
  /** 监听端口。 */
  port?: number;
  /** 监听路径，默认 `/`。 */
  path?: string;
  /** 监听地址。 */
  host?: string;
}

/**
 * 创建并启动一个最小 HTTP 服务器。
 *
 * 适用于自建服务器 / 容器 / 本地开发调试；Serverless 场景请使用
 * Next.js 适配器或直接把 `bot.handleWebhook()` 包进函数入口。
 */
export function createNodeServer(
  bot: WebhookCapable,
  options: NodeServerOptions = {},
): http.Server {
  const path = options.path ?? "/";
  const port = options.port ?? 8080;
  const host = options.host;

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = req.url?.split("?")[0] ?? "/";

    if (req.method === "GET" && (url === "/health" || url === `${path}/health`)) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }

    if (req.method !== "POST" || url !== path) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    try {
      const request = await toWebhookRequest(req);
      const response = await bot.handleWebhook(request);
      res.writeHead(response.status, response.headers);
      res.end(response.body);
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Internal Server Error: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  server.listen(port, host);
  return server;
}

/** Express / Connect 风格的中间件。 */
export type ExpressLikeMiddleware = (
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  next?: (error?: unknown) => void,
) => void | Promise<void>;

/**
 * 创建 Express 中间件。
 *
 * ```ts
 * app.post("/qq/webhook", expressMiddleware(bot));
 * ```
 *
 * 注意：不要对该路由启用 `express.json()` 之类的 body 解析中间件，
 * 签名校验依赖原始请求体。
 */
export function expressMiddleware(bot: WebhookCapable): ExpressLikeMiddleware {
  return async (req, res, next) => {
    try {
      const request = await toWebhookRequest(req);
      const response = await bot.handleWebhook(request);
      res.writeHead(response.status, response.headers);
      res.end(response.body);
    } catch (error) {
      if (next) {
        next(error);
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Server Error");
    }
  };
}

/** Koa 上下文最小结构。 */
export interface KoaLikeContext {
  req: IncomingMessage;
  status: number;
  body?: unknown;
  set(field: string, value: string): void;
}

/**
 * 创建 Koa 中间件。
 *
 * ```ts
 * router.post("/qq/webhook", koaMiddleware(bot));
 * ```
 *
 * 若使用了 `koa-bodyparser`，请确保该路由拿到的是原始流：
 * 本中间件直接读取 `ctx.req`，不依赖 `ctx.request.body`。
 */
export function koaMiddleware(bot: WebhookCapable) {
  return async (ctx: KoaLikeContext, next?: () => Promise<void>): Promise<void> => {
    const request = await toWebhookRequest(ctx.req);
    const response = await bot.handleWebhook(request);
    ctx.status = response.status;
    for (const [key, value] of Object.entries(response.headers)) {
      ctx.set(key, value);
    }
    ctx.body = response.body;
    if (next) {
      // Koa 中间件约定：不调用 next 即终止后续处理
    }
  };
}
