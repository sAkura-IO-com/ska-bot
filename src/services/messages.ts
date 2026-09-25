/**
 * 消息发送 API。
 *
 * 覆盖：文本 / Markdown / 频道消息 / 频道私信 / 富媒体 / 引用回复 /
 * 主动消息 / 撤回 / 输入状态（typing）/ 流式消息 / 互动应答 / 原始透传。
 */

import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { getNextMsgSeq, compact } from "../utils/format.js";
import { normalizeSendResult } from "../utils/format.js";
import {
  channelRoutes,
  dmRoutes,
  interactionPath,
  messagePath,
  streamMessagePath,
} from "../core/routes.js";
import type {
  ChatScope,
  InlineKeyboard,
  MessageResponse,
  StreamMessageRequest,
  UploadScope,
} from "../types.js";
import { ApiError } from "../errors.js";

export interface MessageApiConfig {
  /** 是否具备 markdown 权限。 */
  markdownSupport?: boolean;
  appid: string;
}

/** 发送通用选项。 */
export interface SendOptions {
  /** 引用的消息 ID（被动回复）。 */
  msgId?: string;
  /** 引用的事件 ID。 */
  eventId?: string;
  /** 引用某条的 msg_idx。 */
  messageReference?: string;
  /** 按钮。 */
  keyboard?: InlineKeyboard;
  /** 富媒体 file_info（由上传接口返回）。 */
  mediaFileInfo?: string;
  /** 额外透传字段。 */
  extra?: Record<string, unknown>;
}

/** 消息相关接口的底层封装。 */
export class MessageApi {
  private readonly client: ApiClient;
  private readonly tokenManager: TokenManager;
  private readonly appid: string;
  private readonly markdownSupport: boolean;

  constructor(client: ApiClient, tokenManager: TokenManager, config: MessageApiConfig) {
    this.client = client;
    this.tokenManager = tokenManager;
    this.appid = config.appid;
    this.markdownSupport = config.markdownSupport === true;
  }

  /** 发送纯文本或 Markdown。 */
  async sendText(
    scope: Exclude<ChatScope, "channel" | "dm">,
    targetId: string,
    content: string,
    options: SendOptions = {},
  ): Promise<MessageResponse> {
    return this.send(scope, targetId, options.msgId ? content : content, {
      ...options,
      // 文本走 content 字段
    } as SendOptions);
  }

  /**
   * 通用发送：`content` 文本、`markdown` Markdown、`ark`、`media` 等。
   */
  async send(
    scope: ChatScope,
    targetId: string,
    content: string,
    options: SendOptions = {},
  ): Promise<MessageResponse> {
    const body: Record<string, unknown> = {};
    if (options.msgId) body.msg_id = options.msgId;
    if (options.eventId) body.event_id = options.eventId;
    if (options.keyboard) body.keyboard = options.keyboard;
    if (options.mediaFileInfo) {
      body.msg_type = 7;
      body.media = { file_info: options.mediaFileInfo };
    }
    if (content !== undefined && content !== null && !options.mediaFileInfo) {
      if (this.markdownSupport && !options.mediaFileInfo) {
        body.markdown = { content };
        body.msg_type = 2;
      } else {
        body.content = content;
        body.msg_type = 0;
      }
    }
    if (options.messageReference && !body.message_reference) {
      body.message_reference = { message_id: options.messageReference };
    }
    if (options.extra) Object.assign(body, options.extra);

    if (body.msg_seq === undefined) {
      body.msg_seq = options.msgId ? getNextMsgSeq(options.msgId) : 1;
    }

    return this.sendRaw(scope, targetId, body);
  }

  /** 发送 Markdown 消息（显式指定 msg_type=2）。 */
  async sendMarkdown(
    scope: Exclude<ChatScope, "channel" | "dm">,
    targetId: string,
    content: string,
    options: SendOptions = {},
  ): Promise<MessageResponse> {
    const body: Record<string, unknown> = {
      markdown: { content },
      msg_type: 2,
      msg_seq: options.msgId ? getNextMsgSeq(options.msgId) : 1,
    };
    if (options.msgId) body.msg_id = options.msgId;
    if (options.keyboard) body.keyboard = options.keyboard;
    if (options.extra) Object.assign(body, options.extra);
    return this.sendRaw(scope, targetId, body);
  }

  /** 原始透传发送（自动补全 msg_seq / msg_type）。 */
  async sendRaw(
    scope: ChatScope,
    targetId: string,
    body: Record<string, unknown>,
  ): Promise<MessageResponse> {
    const token = await this.tokenManager.getAccessToken();
    const path = messagePath(scope, targetId);

    if (body.msg_seq === undefined) {
      body.msg_seq = body.msg_id ? getNextMsgSeq(String(body.msg_id)) : 1;
    }
    if (body.msg_type === undefined) {
      if (body.markdown) body.msg_type = 2;
      else if (body.ark) body.msg_type = 3;
      else if (body.embed) body.msg_type = 4;
      else if (body.media) body.msg_type = 7;
      else if (body.content !== undefined) body.msg_type = 0;
    }

    const cleaned = compact(body) as Record<string, unknown>;
    const result = await this.client.request<MessageResponse>(token, "POST", path, cleaned);
    return normalizeSendResult(result);
  }

  /** 发送键盘消息（按钮）。 */
  async sendWithKeyboard(
    scope: Exclude<ChatScope, "channel" | "dm">,
    targetId: string,
    content: string,
    keyboard: InlineKeyboard,
    options: SendOptions = {},
  ): Promise<MessageResponse> {
    return this.send(scope, targetId, content, { ...options, keyboard });
  }

  /** 撤回消息。 */
  async recall(
    scope: ChatScope,
    targetId: string,
    messageId: string,
    hideWarning = false,
  ): Promise<void> {
    const token = await this.tokenManager.getAccessToken();
    let path: string;
    if (scope === "channel") {
      path = `${channelRoutes.messages(targetId)}/${messageId}?hidetip=${hideWarning}`;
    } else if (scope === "dm") {
      path = `${dmRoutes.messages(targetId)}/${messageId}?hidetip=${hideWarning}`;
    } else {
      path = `${messagePath(scope, targetId)}/${messageId}`;
    }
    await this.client.request(token, "DELETE", path);
  }

  /** C2C 输入状态（typing 提示）。 */
  async sendInputNotify(
    openid: string,
    options: { msgId?: string; inputSecond?: number } = {},
  ): Promise<{ refIdx?: string }> {
    const token = await this.tokenManager.getAccessToken();
    const body: Record<string, unknown> = {
      msg_type: 6,
      input_notify: { input_type: 1, input_second: options.inputSecond ?? 60 },
      msg_seq: options.msgId ? getNextMsgSeq(options.msgId) : 1,
    };
    if (options.msgId) body.msg_id = options.msgId;
    const response = await this.client.request<{ ext_info?: { ref_idx?: string } }>(
      token,
      "POST",
      messagePath("c2c", openid),
      body,
    );
    return { refIdx: response.ext_info?.ref_idx };
  }

  /** C2C 流式消息分片。 */
  async sendStreamMessage(openid: string, req: StreamMessageRequest): Promise<MessageResponse> {
    const token = await this.tokenManager.getAccessToken();
    const body = compact(req as Record<string, unknown>);
    if (body.msg_seq === undefined) {
      body.msg_seq = getNextMsgSeq(String(body.msg_id ?? openid));
    }
    return this.client.request<MessageResponse>(
      token,
      "POST",
      streamMessagePath(openid),
      body,
    );
  }

  /** 应答互动事件。 */
  async acknowledgeInteraction(
    interactionId: string,
    code = 0,
    data?: Record<string, unknown>,
  ): Promise<void> {
    const token = await this.tokenManager.getAccessToken();
    if (!interactionId) throw new ApiError("interactionId 不能为空", 0, interactionPath(""));
    await this.client.request(token, "PUT", interactionPath(interactionId), { code, ...(data ? { data } : {}) });
  }

  /** 获取频道文本消息。 */
  async getChannelMessage(channelId: string, messageId: string): Promise<Record<string, unknown>> {
    const token = await this.tokenManager.getAccessToken();
    return this.client.request(token, "GET", channelRoutes.message(channelId, messageId));
  }

  /** 发送频道私信（需先创建会话）。 */
  async createDirectSession(guildId: string, userId: string): Promise<{ guild_id: string; channel_id: string; create_time: string }> {
    const token = await this.tokenManager.getAccessToken();
    return this.client.request(token, "POST", dmRoutes.create(), {
      recipient_id: userId,
      source_guild_id: guildId,
    });
  }

  /** 上传路径所需的场景参数（供媒体 API 使用）。 */
  static uploadScope(scope: ChatScope): UploadScope {
    if (scope !== "c2c" && scope !== "group") {
      throw new ApiError(`该会话场景（${scope}）不支持富媒体上传`, 0, "");
    }
    return scope;
  }
}
