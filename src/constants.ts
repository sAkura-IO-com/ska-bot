/**
 * 平台协议常量：Webhook opcode、intent 掩码、网关事件名、频道枚举等。
 */

/** Webhook / WebSocket 数据包 opcode。 */
export enum OpCode {
  /** 服务端推送事件。 */
  DISPATCH = 0,
  /** 心跳。 */
  HEARTBEAT = 1,
  /** 鉴权。 */
  IDENTIFY = 2,
  /** 恢复连接。 */
  RESUME = 6,
  /** 服务端要求重连。 */
  RECONNECT = 7,
  /** 会话失效。 */
  INVALID_SESSION = 9,
  /** 网关握手。 */
  HELLO = 10,
  /** 心跳确认。 */
  HEARTBEAT_ACK = 11,
  /** HTTP 回调模式回包：告知平台已收到数据。 */
  HTTP_CALLBACK_ACK = 12,
  /** Webhook 回调地址校验。 */
  SIGN_VERIFY = 13,
}

/** Webhook 数据包结构。 */
export interface DataPacket<T = Record<string, unknown>> {
  id?: string;
  op: number;
  d?: T;
  s?: number;
  t?: string;
}

/** Intent 位掩码。 */
export const Intents = {
  GUILDS: 1 << 0,
  GUILD_MEMBERS: 1 << 1,
  GUILD_MESSAGES: 1 << 9,
  GUILD_MESSAGE_REACTIONS: 1 << 10,
  DIRECT_MESSAGE: 1 << 12,
  GROUP_MEMBER: 1 << 24,
  GROUP_AND_C2C_EVENT: 1 << 25,
  INTERACTION: 1 << 26,
  MESSAGE_AUDIT: 1 << 27,
  AUDIO_ACTION: 1 << 29,
  PUBLIC_GUILD_MESSAGES: 1 << 30,
} as const;

export type IntentName = keyof typeof Intents;

/** 默认订阅：群聊 / 单聊 + 互动事件。 */
export const FULL_INTENTS =
  Intents.GROUP_AND_C2C_EVENT | Intents.INTERACTION | Intents.GUILD_MESSAGES;

/** 把 intent 名称数组转换为位掩码。 */
export function resolveIntents(names?: readonly IntentName[]): number {
  if (!names || names.length === 0) return FULL_INTENTS;
  let mask = 0;
  for (const name of names) {
    const bit = Intents[name];
    if (typeof bit === "number") mask |= bit;
  }
  return mask;
}

/** 网关事件名。 */
export const GatewayEvent = {
  READY: "READY",
  RESUMED: "RESUMED",
  // 消息
  C2C_MESSAGE_CREATE: "C2C_MESSAGE_CREATE",
  GROUP_AT_MESSAGE_CREATE: "GROUP_AT_MESSAGE_CREATE",
  GROUP_MESSAGE_CREATE: "GROUP_MESSAGE_CREATE",
  AT_MESSAGE_CREATE: "AT_MESSAGE_CREATE",
  MESSAGE_CREATE: "MESSAGE_CREATE",
  DIRECT_MESSAGE_CREATE: "DIRECT_MESSAGE_CREATE",
  // 审核
  MESSAGE_AUDIT_PASS: "MESSAGE_AUDIT_PASS",
  MESSAGE_AUDIT_REJECT: "MESSAGE_AUDIT_REJECT",
  // 互动
  INTERACTION_CREATE: "INTERACTION_CREATE",
  // 好友
  FRIEND_ADD: "FRIEND_ADD",
  FRIEND_DEL: "FRIEND_DEL",
  C2C_MSG_RECEIVE: "C2C_MSG_RECEIVE",
  C2C_MSG_REJECT: "C2C_MSG_REJECT",
  // 群
  GROUP_ADD_ROBOT: "GROUP_ADD_ROBOT",
  GROUP_DEL_ROBOT: "GROUP_DEL_ROBOT",
  GROUP_MEMBER_ADD: "GROUP_MEMBER_ADD",
  GROUP_MEMBER_REMOVE: "GROUP_MEMBER_REMOVE",
  GROUP_JOIN_REQUEST: "GROUP_JOIN_REQUEST",
  GROUP_MSG_RECEIVE: "GROUP_MSG_RECEIVE",
  GROUP_MSG_REJECT: "GROUP_MSG_REJECT",
  // 频道
  GUILD_CREATE: "GUILD_CREATE",
  GUILD_UPDATE: "GUILD_UPDATE",
  GUILD_DELETE: "GUILD_DELETE",
  CHANNEL_CREATE: "CHANNEL_CREATE",
  CHANNEL_UPDATE: "CHANNEL_UPDATE",
  CHANNEL_DELETE: "CHANNEL_DELETE",
  GUILD_MEMBER_ADD: "GUILD_MEMBER_ADD",
  GUILD_MEMBER_UPDATE: "GUILD_MEMBER_UPDATE",
  GUILD_MEMBER_REMOVE: "GUILD_MEMBER_REMOVE",
  // 表态
  MESSAGE_REACTION_ADD: "MESSAGE_REACTION_ADD",
  MESSAGE_REACTION_REMOVE: "MESSAGE_REACTION_REMOVE",
  // 音视频频道
  AUDIO_OR_LIVE_CHANNEL_MEMBER_ENTER: "AUDIO_OR_LIVE_CHANNEL_MEMBER_ENTER",
  AUDIO_OR_LIVE_CHANNEL_MEMBER_EXIT: "AUDIO_OR_LIVE_CHANNEL_MEMBER_EXIT",
  // 论坛
  FORUM_THREAD_CREATE: "FORUM_THREAD_CREATE",
  FORUM_THREAD_UPDATE: "FORUM_THREAD_UPDATE",
  FORUM_THREAD_DELETE: "FORUM_THREAD_DELETE",
  FORUM_POST_CREATE: "FORUM_POST_CREATE",
  FORUM_POST_DELETE: "FORUM_POST_DELETE",
  FORUM_REPLY_CREATE: "FORUM_REPLY_CREATE",
  FORUM_REPLY_DELETE: "FORUM_REPLY_DELETE",
  FORUM_PUBLISH_AUDIT_RESULT: "FORUM_PUBLISH_AUDIT_RESULT",
  OPEN_FORUM_THREAD_CREATE: "OPEN_FORUM_THREAD_CREATE",
  OPEN_FORUM_THREAD_UPDATE: "OPEN_FORUM_THREAD_UPDATE",
  OPEN_FORUM_THREAD_DELETE: "OPEN_FORUM_THREAD_DELETE",
  OPEN_FORUM_POST_CREATE: "OPEN_FORUM_POST_CREATE",
  OPEN_FORUM_POST_DELETE: "OPEN_FORUM_POST_DELETE",
  OPEN_FORUM_REPLY_CREATE: "OPEN_FORUM_REPLY_CREATE",
  OPEN_FORUM_REPLY_DELETE: "OPEN_FORUM_REPLY_DELETE",
} as const;
export type GatewayEventName = (typeof GatewayEvent)[keyof typeof GatewayEvent];

/** 子频道类型。 */
export enum ChannelType {
  /** 文字子频道。 */
  TEXT = 0,
  /** 语音子频道。 */
  AUDIO = 2,
  /** 子频道分组。 */
  GROUP = 4,
  /** 直播子频道。 */
  LIVE = 10005,
  /** 应用子频道。 */
  APPLICATION = 10006,
  /** 论坛子频道。 */
  FORUM = 10007,
}

/** 子频道子类型。 */
export enum ChannelSubType {
  CHAT = 0,
  ANNOUNCE = 1,
  STRATEGY = 2,
  BLACK = 3,
}

/** 子频道可见性。 */
export enum PrivateType {
  PUBLIC = 0,
  ADMIN = 1,
  SELECTED = 2,
}

/** 发言权限。 */
export enum SpeakPermission {
  ALL = 1,
  SELECTED = 2,
}

/** 表情表态类型。 */
export enum EmojiType {
  /** 系统表情。 */
  SYSTEM = 1,
  /** 自定义表情（emoji）。 */
  EMOJI = 2,
}

/** 帖子/评论审核类型。 */
export enum AuditType {
  THREAD = 1,
  POST = 2,
  REPLY = 3,
}

/** 帖子发布格式。 */
export enum ThreadFormat {
  /** 纯文本。 */
  TEXT = 1,
  /** Markdown。 */
  MARKDOWN = 2,
  /** HTML。 */
  HTML = 3,
  /** RichJson。 */
  RICH_JSON = 4,
}

/** 消息审核结果。 */
export interface MessageAudit {
  message_audit: { audit_id: string };
}

/** 机器人自身信息。 */
export interface BotSelfInfo {
  id: string;
  username: string;
  avatar?: string;
  union_openid?: string;
  [key: string]: unknown;
}

/** 平台 API 根地址。 */
export const DEFAULT_API_BASE_URL = "https://api.sgroup.qq.com";

/** 获取 access_token 的地址。 */
export const DEFAULT_TOKEN_BASE_URL = "https://bots.qq.com";

/** 大文件分块上传阈值（5MB）。 */
export const LARGE_FILE_THRESHOLD = 5 * 1024 * 1024;

/** 单次上传上限（base64 前的原始大小）。 */
export const MAX_UPLOAD_SIZE = 20 * 1024 * 1024;

/** 分块上传片大小上限（24MB）。 */
export const MAX_BLOCK_SIZE = 24 * 1024 * 1024;
