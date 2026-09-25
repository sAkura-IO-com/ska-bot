/**
 * Koa 风格中间件管线。
 *
 * 每个中间件接收 `ctx` 与 `next()`：
 *   - 调用 `next()` 继续向下游传递；
 *   - 不调用 `next()`（或调用 `ctx.stop()`）即短路整条链路；
 *   - 可以在 `await next()` 前后各写逻辑（洋葱模型）。
 */

import type { Dict } from "../utils/object.js";
import type { Logger } from "../types.js";
import type { MessageEvent } from "../events/types.js";

/** 每条消息的上下文。 */
export interface MiddlewareContext {
  /** 事件对象（可被中间件改写）。 */
  message: MessageEvent;
  /** 复用的临时状态槽，用于中间件之间共享数据。 */
  state: Dict;
  /** 日志。 */
  log: Logger;
  /** 停止链路。 */
  stop(reason?: string): void;
  /** 是否已停止。 */
  readonly stopped: boolean;
  /** 停止原因。 */
  readonly stopReason: string | undefined;
  /** 仅在短路时设置：向用户回应的文本。 */
  shortCircuitReply?: string;
}

export type Middleware = (ctx: MiddlewareContext, next: () => Promise<void>) => Promise<void>;

/** 创建上下文对象。 */
export function createMiddlewareContext(options: {
  message: MessageEvent;
  log: Logger;
}): MiddlewareContext {
  let stopped = false;
  let stopReason: string | undefined;

  return {
    message: options.message,
    state: {},
    log: options.log,
    get stopped() {
      return stopped;
    },
    get stopReason() {
      return stopReason;
    },
    stop(reason?: string) {
      stopped = true;
      stopReason = reason;
    },
  };
}

/**
 * 执行中间件链（洋葱模型）。
 *
 * 任一中间件未调用 `next()` 时，后续链路（含最终的事件处理器）不会执行。
 */
export async function runMiddlewareChain(
  middlewares: Middleware[],
  ctx: MiddlewareContext,
  final?: () => Promise<void>,
): Promise<void> {
  let index = -1;

  const dispatch = async (position: number): Promise<void> => {
    if (position <= index) {
      throw new Error("中间件链中 next() 被重复调用");
    }
    index = position;

    const middleware = middlewares[position];
    if (!middleware) {
      if (final) await final();
      return;
    }

    await middleware(ctx, () => dispatch(position + 1));
  };

  await dispatch(0);
}
