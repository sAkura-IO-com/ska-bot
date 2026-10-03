/**
 * 事件类型定义。
 *
 * 覆盖 QQ 开放平台全部对外事件：消息、审核、互动、好友、群聊、
 * 频道、成员、表态、音视频子频道、论坛。
 */

import type { MessageElem } from "../message/elements.js";
import type { RawAttachment } from "../message/parser.js";
import type { Dict } from "../utils/object.js";
import type { InteractionEvent } from "../types.js";

/** 事件基类字段。 */
export interface EventBase {
  /** 事件 ID。 */
  event_id?: string;
  /** 事件所属场景。 */
  post_type: string;
  /** 事件子类型。 */
  sub_type?: string;
  /** 原始事件名。 */
  raw_event?: string;
}

// ============ 消息事件 ============

/** 消息作者。 */
export interface MessageAuthor {
  /** 频道 / 私信场景：用户 ID。 */
  id?: string;
  /** 频道场景：昵称。 */
  username?: string;
  /** 群聊 / 单聊场景：成员 openid。 */
  member_openid?: string;
  /** 单聊场景：用户 openid。 */
  user_openid?: string;
  /** 是否为机器人。 */
  bot?: boolean;
  /** 频道场景：是否为频道主。 */
  union_openid?: string;
}

/** @ 元素。 */
export interface Mention {
  id?: string;
  username?: string;
  user_openid?: string;
  member_openid?: string;
  bot?: boolean;
  /** 被 @ 的是机器人自己。全量消息模式下发，官方文档未记载。 */
  is_you?: boolean;
  scope?: string;
}

/** 消息事件负载（频道 / 群聊 / 单聊通用）。 */
export interface RawMessageEvent {
  id?: string;
  content?: string;
  timestamp?: string | number;
  channel_id?: string;
  guild_id?: string;
  group_id?: string;
  group_openid?: string;
  author?: MessageAuthor;
  member?: { user?: MessageAuthor; nick?: string; roles?: string[]; joined_at?: string };
  mentions?: Mention[];
  attachments?: RawAttachment[];
  message_reference?: { message_id?: string };
  message_type?: number;
  message_scene?: { source?: string; ext?: string[] };
  msg_elements?: Array<{
    msg_idx?: string;
    content?: string;
    attachments?: RawAttachment[];
  }>;
  seq?: number;
  seq_in_channel?: number;
  msg_idx?: string;
  [key: string]: unknown;
}

/** 已解析的消息事件。 */
export interface MessageEvent extends EventBase {
  /** 场景：`guild` 频道、`direct` 频道私信、`group` 群聊、`private` 单聊。 */
  message_type: "guild" | "direct" | "group" | "private";
  /** 消息 ID。 */
  id: string;
  /** 原始消息 ID（与 `id` 相同，兼容旧接口）。 */
  message_id: string;
  /** 消息段数组。 */
  message: MessageElem[];
  /** 原始文本。 */
  raw_message: string;
  /** 纯文本（剔除富元素，且不含对机器人自己的 @）。 */
  plain_text: string;
  /** 本条消息是否 @ 了机器人自己。艾特模式恒为 true。 */
  mentioned_me?: boolean;
  /** 消息中的 @ 列表（平台下发时才有）。 */
  mentions?: Mention[];
  /** 作者信息。 */
  sender: {
    user_id: string;
    user_name: string;
    /** 群 / 单聊场景的 openid。 */
    openid?: string;
    /** 作者是否为机器人（含其它机器人）。 */
    bot?: boolean;
  };
  /** 会话 ID：群 openid / 用户 openid / 子频道 ID。 */
  group_id?: string;
  user_openid?: string;
  channel_id?: string;
  guild_id?: string;
  /** 引用的消息。 */
  source?: { id: string; message_id: string };
  /** 附件。 */
  attachments?: RawAttachment[];
  timestamp: number;
  raw: RawMessageEvent;
  /** 原始事件名。 */
  raw_event: string;
}

// ============ 审核事件 ============

export interface MessageAuditEvent extends EventBase {
  message_type: "audit";
  /** `pass` 或 `reject`。 */
  sub_type: "pass" | "reject";
  audit_id: string;
  message_id: string;
  channel_id?: string;
  guild_id?: string;
  group_openid?: string;
  reason?: string;
  raw: Dict;
}

// ============ 互动事件 ============

export interface ActionEvent extends EventBase {
  message_type: "action";
  scene: "c2c" | "group" | "guild";
  /** 互动事件 ID，用于应答。 */
  interaction_id: string;
  /** 按钮 ID。 */
  button_id?: string;
  /** 按钮携带的数据。 */
  button_data?: string;
  /** 触发用户。 */
  operator_id?: string;
  user_openid?: string;
  group_openid?: string;
  guild_id?: string;
  channel_id?: string;
  /** 原始互动数据。 */
  data: InteractionEvent;
  raw: Dict;
}

// ============ 好友 / 单聊事件 ============

export interface FriendEvent extends EventBase {
  message_type: "friend";
  /** `increase` 添加好友、`decrease` 删除好友、`receive_open` / `receive_close` 主动消息开关。 */
  sub_type: "increase" | "decrease" | "receive_open" | "receive_close";
  user_openid: string;
  timestamp: number;
  raw: Dict;
}

// ============ 群聊事件 ============

export interface GroupEvent extends EventBase {
  message_type: "group";
  sub_type: "increase" | "decrease" | "receive_open" | "receive_close";
  group_openid: string;
  operator_id: string;
  timestamp: number;
  raw: Dict;
}

export interface GroupMemberEvent extends EventBase {
  message_type: "group_member";
  sub_type: "increase" | "decrease";
  group_openid: string;
  user_openid: string;
  timestamp: number;
  raw: Dict;
}

export interface GroupJoinRequestEvent extends EventBase {
  message_type: "group_join_request";
  group_openid: string;
  user_openid: string;
  join_request_id?: string;
  username?: string;
  apply_at?: string;
  apply_source?: string;
  verify_info?: Dict;
  raw: Dict;
}

// ============ 频道事件 ============

export interface GuildEvent extends EventBase {
  message_type: "guild";
  sub_type: "increase" | "update" | "decrease";
  guild_id: string;
  operator_id?: string;
  raw: Dict;
}

export interface ChannelEvent extends EventBase {
  message_type: "channel";
  sub_type: "increase" | "update" | "decrease" | "enter" | "exit";
  guild_id: string;
  channel_id: string;
  operator_id?: string;
  raw: Dict;
}

export interface GuildMemberEvent extends EventBase {
  message_type: "guild_member";
  sub_type: "increase" | "update" | "decrease";
  guild_id: string;
  user_id: string;
  operator_id?: string;
  raw: Dict;
}

// ============ 表态事件 ============

export interface ReactionEvent extends EventBase {
  message_type: "reaction";
  sub_type: "add" | "remove";
  guild_id: string;
  channel_id: string;
  message_id: string;
  user_id: string;
  /** 表情类型：1 系统、2 自定义。 */
  emoji_type: number;
  emoji_id: string;
  raw: Dict;
}

// ============ 论坛事件 ============

export interface ForumEvent extends EventBase {
  message_type: "forum";
  /** 例如 `thread.create` / `post.delete`。 */
  sub_type: string;
  guild_id: string;
  channel_id: string;
  thread_id?: string;
  post_id?: string;
  reply_id?: string;
  author_id?: string;
  raw: Dict;
}

// ============ 通用事件联合 ============

export type QQEvent =
  | MessageEvent
  | MessageAuditEvent
  | ActionEvent
  | FriendEvent
  | GroupEvent
  | GroupMemberEvent
  | GroupJoinRequestEvent
  | GuildEvent
  | ChannelEvent
  | GuildMemberEvent
  | ReactionEvent
  | ForumEvent;

/** 事件名 → 事件类型映射（用于 `bot.on` 的类型推导）。 */
export interface EventMap {
  // 消息
  "message.guild": MessageEvent;
  "message.direct": MessageEvent;
  "message.group": MessageEvent;
  "message.group.at": MessageEvent;
  "message.private": MessageEvent;
  "message.private.friend": MessageEvent;
  "message.private.direct": MessageEvent;
  // 审核
  "message.audit.pass": MessageAuditEvent;
  "message.audit.reject": MessageAuditEvent;
  // 互动
  "notice.action": ActionEvent;
  "notice.friend.action": ActionEvent;
  "notice.group.action": ActionEvent;
  "notice.guild.action": ActionEvent;
  // 好友
  "notice.friend.increase": FriendEvent;
  "notice.friend.decrease": FriendEvent;
  "notice.friend.receive_open": FriendEvent;
  "notice.friend.receive_close": FriendEvent;
  // 群聊
  "notice.group.increase": GroupEvent;
  "notice.group.decrease": GroupEvent;
  "notice.group.receive_open": GroupEvent;
  "notice.group.receive_close": GroupEvent;
  "notice.group.member.increase": GroupMemberEvent;
  "notice.group.member.decrease": GroupMemberEvent;
  "notice.group.join_request": GroupJoinRequestEvent;
  // 频道
  "notice.guild.increase": GuildEvent;
  "notice.guild.update": GuildEvent;
  "notice.guild.decrease": GuildEvent;
  "notice.channel.increase": ChannelEvent;
  "notice.channel.update": ChannelEvent;
  "notice.channel.decrease": ChannelEvent;
  "notice.channel.enter": ChannelEvent;
  "notice.channel.exit": ChannelEvent;
  "notice.guild.member.increase": GuildMemberEvent;
  "notice.guild.member.update": GuildMemberEvent;
  "notice.guild.member.decrease": GuildMemberEvent;
  // 表态
  "notice.reaction.add": ReactionEvent;
  "notice.reaction.remove": ReactionEvent;
  // 论坛
  "notice.forum": ForumEvent;
  "notice.forum.thread.create": ForumEvent;
  "notice.forum.thread.update": ForumEvent;
  "notice.forum.thread.delete": ForumEvent;
  "notice.forum.post.create": ForumEvent;
  "notice.forum.post.delete": ForumEvent;
  "notice.forum.reply.create": ForumEvent;
  "notice.forum.reply.delete": ForumEvent;
  "notice.forum.audit": ForumEvent;
  // 系统
  system: Dict;
}
