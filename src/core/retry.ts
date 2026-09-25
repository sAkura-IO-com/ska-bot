/**
 * 重试策略。
 *
 * 适配 Serverless：不依赖定时器做后台刷新，重试只发生在单次请求生命周期内。
 */

import { ApiError } from "../errors.js";
import { formatErrorMessage } from "../utils/format.js";
import type { Logger } from "../types.js";
import { sleep } from "../utils/format.js";

export interface RetryPolicy {
  /** 最大重试次数（不含首次请求）。 */
  maxRetries: number;
  /** 首次退避时长。 */
  baseDelayMs: number;
  /** 退避上限。 */
  maxDelayMs: number;
  /** 判定是否可重试。 */
  isRetryable?: (error: unknown) => boolean;
  /** 单次重试的时间预算（毫秒）；超出则放弃，避免 Serverless 超时。 */
  budgetMs?: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 300,
  maxDelayMs: 3_000,
  budgetMs: 10_000,
};

export const UPLOAD_RETRY_POLICY: RetryPolicy = {
  maxRetries: 3,
  baseDelayMs: 500,
  maxDelayMs: 5_000,
  budgetMs: 30_000,
};

export const TOKEN_RETRY_POLICY: RetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 500,
  maxDelayMs: 3_000,
  budgetMs: 10_000,
};

function defaultIsRetryable(error: unknown): boolean {
  if (error instanceof ApiError) return error.isRetryable;
  // 网络层错误（fetch 抛出的 TypeError / AbortError）视为可重试
  if (error instanceof Error && error.name === "AbortError") return false;
  return true;
}

/**
 * 执行带指数退避的重试。
 *
 * @param fn 待执行操作
 * @param policy 重试策略
 * @param logger 日志
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  logger?: Logger,
): Promise<T> {
  const isRetryable = policy.isRetryable ?? defaultIsRetryable;
  const startedAt = Date.now();
  let lastError: unknown;

  for (let attempt = 0; attempt <= policy.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      const canRetry = isRetryable(error);
      const elapsed = Date.now() - startedAt;
      const withinBudget = policy.budgetMs === undefined || elapsed < policy.budgetMs;

      if (!canRetry || attempt >= policy.maxRetries || !withinBudget) {
        throw error;
      }

      const delay = Math.min(policy.baseDelayMs * 2 ** attempt, policy.maxDelayMs);
      logger?.debug?.(
        `[ska-bot:retry] 第 ${attempt + 1}/${policy.maxRetries} 次重试，${delay}ms 后继续，原因: ${formatErrorMessage(error)}`,
      );
      await sleep(delay);
    }
  }

  throw lastError;
}
