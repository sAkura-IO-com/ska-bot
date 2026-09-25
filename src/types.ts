/**
 * 协议层公共类型定义。
 *
 * 与 QQ 机器人开放平台 HTTP / Webhook 协议直接相关的数据结构，
 * 不包含任何上层业务概念。
 */

// ============ 日志 ============

/** SDK 内部使用的日志接口，可对接任意日志库。 */
export interface Logger {
  info(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
  warn?(msg: string, meta?: Record<string, unknown>): void;
  debug?(msg: string, meta?: Record<string, unknown>): void;
}

/** 日志级别。 */
export type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "silent";

// ============ 凭据 ============

/** 机器人凭据。 */
export interface Credentials {
  appid: string;
  secret: string;
}

// ============ 会话场景 ============

/** 会话场景：文字子频道、频道私信、群聊、单聊。 */
export type ChatScope = "channel" | "dm" | "group" | "c2c";

/** 支持富媒体上传的场景（仅群聊 / 单聊）。 */
export type UploadScope = "group" | "c2c";

// ============ 通用响应 ============

/** 消息发送响应。 */
export interface MessageResponse {
  id: string;
  timestamp: number | string;
  /** 引用索引，可用于后续消息引用。 */
  ext_info?: { ref_idx?: string };
  [key: string]: unknown;
}

/** 文件上传响应。 */
export interface UploadMediaResponse {
  file_uuid: string;
  file_info: string;
  /** 有效期（秒）。 */
  ttl: number;
  id?: string;
  raw_url?: string;
}

/** 分块上传的单个分片。 */
export interface UploadPart {
  index: number;
  presigned_url: string;
}

/** 分块上传 prepare 响应。 */
export interface UploadPrepareResponse {
  upload_id: string;
  block_size: number;
  parts: UploadPart[];
  concurrency?: number;
  retry_timeout?: number;
}

/** 分块上传 prepare 请求所需的哈希。 */
export interface UploadPrepareHashes {
  md5: string;
  sha1: string;
  md5_10m: string;
}

// ============ 媒体类型 ============

/** 平台媒体类型编号。 */
export enum MediaFileType {
  IMAGE = 1,
  VIDEO = 2,
  /** 语音。 */
  AUDIO = 3,
  FILE = 4,
}

/** 富媒体消息元素类型。 */
export type MediaElementType = "image" | "video" | "audio";

// ============ 流式消息 ============

export const StreamInputMode = {
  APPEND: "append",
  REPLACE: "replace",
} as const;
export type StreamInputMode = (typeof StreamInputMode)[keyof typeof StreamInputMode];

/** 1 = 生成中；10 = 生成结束。 */
export const StreamInputState = {
  GENERATING: 1,
  DONE: 10,
} as const;
export type StreamInputState = (typeof StreamInputState)[keyof typeof StreamInputState];

export const StreamContentType = {
  TEXT: "text",
  MARKDOWN: "markdown",
} as const;
export type StreamContentType = (typeof StreamContentType)[keyof typeof StreamContentType];

export interface StreamMessageRequest {
  input_mode?: StreamInputMode;
  input_state?: StreamInputState;
  content_type?: StreamContentType;
  content_raw?: string;
  event_id?: string;
  msg_id?: string;
  stream_msg_id?: string;
  msg_seq?: number;
  index?: number;
  is_wakeup?: boolean;
}

// ============ 消息类型编号 ============

/** 平台 `msg_type` 取值。 */
export const MsgType = {
  /** 纯文本。 */
  TEXT: 0,
  /** Markdown。 */
  MARKDOWN: 2,
  /** Ark 模板。 */
  ARK: 3,
  /** Embed 卡片（仅频道 / 频道私信）。 */
  EMBED: 4,
  /** 富媒体（图片 / 视频 / 语音 / 文件）。 */
  MEDIA: 7,
} as const;
export type MsgType = (typeof MsgType)[keyof typeof MsgType];

// ============ 键盘 / 按钮 ============

/** 按钮点击行为类型。 */
export const ButtonActionType = {
  /** 跳转链接（仅频道可用）。 */
  LINK: 0,
  /** 回调：平台下发 INTERACTION_CREATE 事件。 */
  CALLBACK: 1,
  /** 指令：把文本填入输入框。 */
  COMMAND: 2,
} as const;
export type ButtonActionType = (typeof ButtonActionType)[keyof typeof ButtonActionType];

export interface KeyboardButtonRenderData {
  label: string;
  visited_label: string;
  /** 0 灰色线框、1 蓝色线框。 */
  style: number;
}

export interface KeyboardButtonAction {
  /** 0 跳转、1 回调、2 指令。 */
  type: number;
  permission: { type: number };
  /** 链接 / 回调数据 / 指令文本。 */
  data: string;
  /** 仅频道支持，指令是否带回复。 */
  reply?: boolean;
  enter?: boolean;
  unsupport_tips?: string;
}

export interface KeyboardButton {
  id: string;
  render_data: KeyboardButtonRenderData;
  action: KeyboardButtonAction;
}

export interface KeyboardRow {
  buttons: KeyboardButton[];
}

export interface InlineKeyboard {
  content: { rows: KeyboardRow[] };
  bot_appid?: string;
}

// ============ 交互事件 ============

/** INTERACTION_CREATE 事件负载。 */
export interface InteractionEvent {
  id: string;
  /** 事件类型：2001 配置查询；2002 配置更新。 */
  type?: number;
  scene?: "c2c" | "group" | "guild";
  chat_type?: number;
  timestamp?: number | string;
  guild_id?: string;
  channel_id?: string;
  user_openid?: string;
  group_openid?: string;
  group_member_openid?: string;
  data?: {
    type?: number;
    resolved?: {
      button_id?: string;
      button_data?: string;
      user_id?: string;
      message_id?: string;
      feature_id?: string;
    };
  };
  [key: string]: unknown;
}

// ============ 出站元信息 ============

/** 发送后回调携带的元信息。 */
export interface OutboundMeta {
  text?: string;
  mediaType?: MediaElementType | "file";
  mediaUrl?: string;
}
