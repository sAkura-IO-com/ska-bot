/**
 * C2C 流式消息会话。
 *
 * 平台只对单聊开放 `stream_messages`。本模块把「逐 token 输出」适配为
 * 协议要求的 `index + msg_seq` 序列：
 *   - `update(fullText)` 发送「生成中」分片（replace 语义，传当前全文）
 *   - `complete()` 发送「生成结束」分片
 *
 * Serverless 注意：整个流式会话需要在一个请求生命周期内完成。
 * 若上游是大模型流式输出，请在同一个回调里 `await` 完整结束。
 */

import type { MessageApi } from "./services/messages.js";
import { StreamContentType, StreamInputMode, StreamInputState } from "./types.js";
import type { Logger, MessageResponse } from "./types.js";
import { formatErrorMessage } from "./utils/format.js";
import { getNextMsgSeq } from "./utils/format.js";

/** 默认节流间隔。 */
const DEFAULT_THROTTLE_MS = 500;
const MIN_THROTTLE_MS = 300;

/** 限流重试。 */
const MAX_FLUSH_RETRIES = 3;
const RATE_LIMIT_BASE_DELAY_MS = 1000;

export interface StreamSessionOptions {
  /** 目标用户 openid。 */
  openid: string;
  /** 触发消息 ID。 */
  msgId: string;
  /** 事件 ID，默认取 `msgId`。 */
  eventId?: string;
  /** 节流间隔，默认 500ms（最小 300ms）。 */
  throttleMs?: number;
  logger?: Logger;
}

/** 单聊流式会话控制器。 */
export class StreamSession {
  private readonly api: MessageApi;
  private readonly options: StreamSessionOptions;
  private readonly throttleMs: number;
  private readonly eventId: string;

  private streamMsgId: string | undefined;
  private index = 0;
  private msgSeq: number | null = null;
  private lastFlushAt = 0;
  private lastSentText = "";
  private pendingText = "";
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInProgress = false;
  private flushPromise: Promise<MessageResponse | undefined> | null = null;
  private completed = false;
  /** 是否已经发过首帧。 */
  private started = false;

  constructor(api: MessageApi, options: StreamSessionOptions) {
    this.api = api;
    this.options = options;
    this.throttleMs = Math.max(options.throttleMs ?? DEFAULT_THROTTLE_MS, MIN_THROTTLE_MS);
    this.eventId = options.eventId ?? options.msgId;
  }

  /** 当前已发送的全文。 */
  get currentText(): string {
    return this.lastSentText;
  }

  /**
   * 更新当前全文（replace 语义）。
   *
   * 受节流控制，最多每 `throttleMs` 发送一次。
   */
  async update(fullText: string): Promise<void> {
    if (this.completed) return;
    this.pendingText = fullText;

    const elapsed = Date.now() - this.lastFlushAt;
    if (this.flushInProgress) return;

    if (elapsed >= this.throttleMs) {
      await this.flush(StreamInputState.GENERATING);
      return;
    }

    if (!this.pendingTimer) {
      const wait = this.throttleMs - elapsed;
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        if (!this.completed) {
          this.flush(StreamInputState.GENERATING).catch((error) => {
            this.options.logger?.error?.(
              `[ska-bot:stream] 节流刷新失败: ${formatErrorMessage(error)}`,
            );
          });
        }
      }, wait);
    }
  }

  /** 结束流式输出。 */
  async complete(): Promise<MessageResponse | undefined> {
    if (this.completed) return undefined;
    this.completed = true;

    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.flushPromise) {
      await this.flushPromise.catch(() => undefined);
    }

    // 未发送过任何内容时也需要发一次完整帧
    return this.flush(StreamInputState.DONE);
  }

  /** 中断（不发送结束帧）。 */
  cancel(): void {
    this.completed = true;
    if (this.pendingTimer) {
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  // ============ 内部实现 ============

  private async flush(state: StreamInputState): Promise<MessageResponse | undefined> {
    if (this.flushInProgress) return undefined;
    if (this.pendingText === this.lastSentText && state !== StreamInputState.DONE) return undefined;

    this.flushInProgress = true;
    const promise = this.doFlush(state);
    this.flushPromise = promise;
    return promise;
  }

  private async doFlush(state: StreamInputState): Promise<MessageResponse | undefined> {
    let failed = false;
    try {
      if (this.msgSeq === null) {
        this.msgSeq = getNextMsgSeq(this.options.msgId || this.options.openid);
      }

      const currentIndex = this.index++;
      const response = await this.sendWithRetry({
        input_mode: StreamInputMode.REPLACE,
        input_state: state,
        content_type: StreamContentType.MARKDOWN,
        content_raw: this.pendingText,
        event_id: this.eventId,
        msg_id: this.options.msgId,
        msg_seq: this.msgSeq,
        index: currentIndex,
        ...(this.streamMsgId ? { stream_msg_id: this.streamMsgId } : {}),
      });

      if (response?.id && !this.streamMsgId) {
        this.streamMsgId = response.id;
      }

      this.lastSentText = this.pendingText;
      this.lastFlushAt = Date.now();
      this.started = true;
      return response;
    } catch (error) {
      failed = true;
      this.options.logger?.error?.(
        `[ska-bot:stream] 发送失败（state=${state}）: ${formatErrorMessage(error)}`,
      );
      throw error;
    } finally {
      this.flushInProgress = false;
      if (
        !failed &&
        !this.completed &&
        this.pendingText !== this.lastSentText &&
        !this.pendingTimer &&
        state !== StreamInputState.DONE
      ) {
        await this.flush(StreamInputState.GENERATING);
      }
    }
  }

  private async sendWithRetry(
    request: Parameters<MessageApi["sendStreamMessage"]>[1],
  ): Promise<MessageResponse | undefined> {
    for (let attempt = 0; attempt <= MAX_FLUSH_RETRIES; attempt++) {
      try {
        return await this.api.sendStreamMessage(this.options.openid, request);
      } catch (error) {
        if (!isRateLimitError(error) || attempt >= MAX_FLUSH_RETRIES) throw error;

        const delay = RATE_LIMIT_BASE_DELAY_MS * 2 ** attempt;
        this.options.logger?.debug?.(
          `[ska-bot:stream] 触发限流，${delay}ms 后重试（${attempt + 1}/${MAX_FLUSH_RETRIES}）`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
        request.index = this.index++;
      }
    }
    return undefined;
  }
}

function isRateLimitError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { httpStatus?: number; bizCode?: number; isRateLimit?: boolean };
  if (candidate.isRateLimit) return true;
  if (candidate.httpStatus === 429) return true;
  if (candidate.bizCode === 50002) return true;
  return false;
}
