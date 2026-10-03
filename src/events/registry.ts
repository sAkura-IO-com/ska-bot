/**
 * 事件注册表与解析器。
 *
 * 采用与 zhinjs/qq-official-bot 相同的设计：用一张表描述
 * 「网关事件名 → 内部事件名 → 解析函数」，新增事件只需增加一行。
 */

import { GatewayEvent } from "../constants.js";
import type { Dict } from "../utils/object.js";
import { extractPlainText, parseMessage } from "../message/parser.js";
import type {
  ActionEvent,
  ChannelEvent,
  EventMap,
  ForumEvent,
  FriendEvent,
  GroupEvent,
  GroupJoinRequestEvent,
  GroupMemberEvent,
  GuildEvent,
  GuildMemberEvent,
  MessageAuditEvent,
  MessageEvent,
  RawMessageEvent,
  ReactionEvent,
} from "./types.js";

/** 解析结果。 */
export type ResolvedEvent =
  | { type: "message"; name: keyof EventMap; event: MessageEvent }
  | { type: "action"; name: keyof EventMap; event: ActionEvent }
  | { type: "notice"; name: keyof EventMap; event: Exclude<EventMap[keyof EventMap], MessageEvent | ActionEvent> }
  | { type: "ready"; name: "system"; event: Dict }
  | { type: "raw"; name: "system"; event: Dict };

/** 事件注册项。 */
export interface EventRegistration {
  /** 网关事件名。 */
  gateway: string;
  /** 内部事件名。 */
  name: keyof EventMap;
  /** 解析函数。 */
  parser: (payload: Dict, rawEvent: string) => unknown;
  /** 动态解析内部事件名（如互动事件按场景区分）。 */
  resolve?: (payload: Dict) => keyof EventMap;
  /** 同时额外派发的事件名。 */
  also?: readonly (keyof EventMap)[];
}

// ============ 解析函数 ============

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallback;
}

/** 解析消息事件（频道 / 群聊 / 单聊通用）。 */
export function parseMessageEvent(
  payload: Dict,
  rawEvent: string,
  scene: MessageEvent["message_type"],
): MessageEvent {
  const raw = payload as RawMessageEvent;
  const author = raw.author ?? {};
  const memberUser = raw.member?.user;

  const parsed = parseMessage({
    content: raw.content,
    messageReference: raw.message_reference,
    attachments: raw.attachments,
    mentions: raw.mentions,
  });

  const userId = asString(
    author.member_openid ?? author.user_openid ?? author.id ?? memberUser?.id,
  );
  const userName = asString(author.username ?? raw.member?.nick ?? "");
  const messageId = asString(raw.id);

  const isGroup = scene === "group";
  const isPrivate = scene === "private";

  // 艾特模式的 mentions 不含机器人自身（官方明确），只有全量模式才靠 is_you 标记
  const mentionedMe = isGroup
    ? rawEvent === GatewayEvent.GROUP_AT_MESSAGE_CREATE || isSelfMentioned(raw)
    : undefined;

  const event: MessageEvent = {
    post_type: "message",
    sub_type: isGroup ? (mentionedMe ? "at" : "normal") : scene,
    raw_event: rawEvent,
    message_type: scene,
    id: messageId,
    message_id: messageId,
    message: parsed.elements,
    raw_message: asString(raw.content),
    plain_text: parsed.plainText,
    mentioned_me: mentionedMe,
    sender: {
      user_id: userId,
      user_name: userName,
      openid: isGroup || isPrivate ? userId : undefined,
      bot: author.bot,
    },
    group_id: isGroup ? asString(raw.group_openid ?? raw.group_id) : undefined,
    user_openid: isPrivate || isGroup ? userId : undefined,
    channel_id: asString(raw.channel_id),
    guild_id: asString(raw.guild_id),
    timestamp: asNumber(raw.timestamp, Date.now()),
    raw,
  };

  if (!event.channel_id) delete (event as Partial<MessageEvent>).channel_id;
  if (!event.guild_id) delete (event as Partial<MessageEvent>).guild_id;

  if (raw.message_reference?.message_id) {
    event.source = { id: raw.message_reference.message_id, message_id: raw.message_reference.message_id };
  }

  if (raw.attachments && raw.attachments.length > 0) {
    event.attachments = raw.attachments;
  }

  if (raw.mentions && raw.mentions.length > 0) {
    event.mentions = raw.mentions;
  }

  return event;
}

/** 解析审核事件。 */
export function parseAuditEvent(
  payload: Dict,
  rawEvent: string,
  subType: "pass" | "reject",
): MessageAuditEvent {
  const d = (payload.message_audit ?? payload) as Dict;
  return {
    post_type: "message",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "audit",
    audit_id: asString(d.audit_id),
    message_id: asString(d.message_id),
    channel_id: asString(d.channel_id) || undefined,
    guild_id: asString(d.guild_id) || undefined,
    group_openid: asString(d.group_openid) || undefined,
    reason: asString(d.reason) || undefined,
    raw: payload,
  };
}

/** 解析互动事件。 */
export function parseActionEvent(payload: Dict, rawEvent: string): ActionEvent {
  const scene = (payload.scene as ActionEvent["scene"]) ?? "c2c";
  const data = (payload.data ?? {}) as Dict;
  const resolved = (data.resolved ?? {}) as Dict;

  const operatorId = asString(
    payload.user_openid ?? payload.group_member_openid ?? resolved.user_id,
  );

  return {
    post_type: "notice",
    sub_type: "action",
    raw_event: rawEvent,
    message_type: "action",
    scene,
    interaction_id: asString(payload.id),
    button_id: asString(resolved.button_id) || undefined,
    button_data: asString(resolved.button_data) || undefined,
    operator_id: operatorId,
    user_openid: asString(payload.user_openid) || undefined,
    group_openid: asString(payload.group_openid) || undefined,
    guild_id: asString(payload.guild_id) || undefined,
    channel_id: asString(payload.channel_id) || undefined,
    data: payload as ActionEvent["data"],
    raw: payload,
  };
}

/** 解析好友事件。 */
export function parseFriendEvent(
  payload: Dict,
  rawEvent: string,
  subType: FriendEvent["sub_type"],
): FriendEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "friend",
    user_openid: asString(payload.openid ?? payload.user_openid),
    timestamp: asNumber(payload.timestamp, Date.now()),
    raw: payload,
  };
}

/** 解析群事件。 */
export function parseGroupEvent(
  payload: Dict,
  rawEvent: string,
  subType: GroupEvent["sub_type"],
): GroupEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "group",
    group_openid: asString(payload.group_openid),
    operator_id: asString(payload.op_member_openid ?? payload.operator_id),
    timestamp: asNumber(payload.timestamp, Date.now()),
    raw: payload,
  };
}

/** 解析群成员变更事件。 */
export function parseGroupMemberEvent(
  payload: Dict,
  rawEvent: string,
  subType: GroupMemberEvent["sub_type"],
): GroupMemberEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "group_member",
    group_openid: asString(payload.group_openid),
    user_openid: asString(payload.member_openid ?? payload.user_openid ?? payload.openid),
    timestamp: asNumber(payload.timestamp, Date.now()),
    raw: payload,
  };
}

/** 解析入群申请事件。 */
export function parseGroupJoinRequestEvent(payload: Dict, rawEvent: string): GroupJoinRequestEvent {
  return {
    post_type: "notice",
    sub_type: "join_request",
    raw_event: rawEvent,
    message_type: "group_join_request",
    group_openid: asString(payload.group_openid),
    user_openid: asString(payload.member_openid ?? payload.user_openid),
    join_request_id: asString(payload.join_request_id) || undefined,
    username: asString(payload.username) || undefined,
    apply_at: asString(payload.apply_at) || undefined,
    apply_source: asString(payload.apply_source) || undefined,
    verify_info: payload.verify_info as Dict | undefined,
    raw: payload,
  };
}

/** 解析频道事件。 */
export function parseGuildEvent(
  payload: Dict,
  rawEvent: string,
  subType: GuildEvent["sub_type"],
): GuildEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "guild",
    guild_id: asString(payload.id ?? payload.guild_id),
    operator_id: asString(payload.op_user_id) || undefined,
    raw: payload,
  };
}

/** 解析子频道事件。 */
export function parseChannelEvent(
  payload: Dict,
  rawEvent: string,
  subType: ChannelEvent["sub_type"],
): ChannelEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "channel",
    guild_id: asString(payload.guild_id),
    channel_id: asString(payload.id ?? payload.channel_id),
    operator_id: asString(payload.op_user_id) || undefined,
    raw: payload,
  };
}

/** 解析频道成员事件。 */
export function parseGuildMemberEvent(
  payload: Dict,
  rawEvent: string,
  subType: GuildMemberEvent["sub_type"],
): GuildMemberEvent {
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "guild_member",
    guild_id: asString(payload.guild_id),
    user_id: asString((payload.user as Dict | undefined)?.id ?? payload.user_id),
    operator_id: asString(payload.op_user_id) || undefined,
    raw: payload,
  };
}

/** 解析表态事件。 */
export function parseReactionEvent(
  payload: Dict,
  rawEvent: string,
  subType: ReactionEvent["sub_type"],
): ReactionEvent {
  const emoji = (payload.emoji ?? {}) as Dict;
  const target = (payload.target ?? {}) as Dict;
  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "reaction",
    guild_id: asString(payload.guild_id),
    channel_id: asString(payload.channel_id),
    message_id: asString(target.id),
    user_id: asString(payload.user_id),
    emoji_type: asNumber(emoji.type, 1),
    emoji_id: asString(emoji.id),
    raw: payload,
  };
}

/** 解析论坛事件。 */
export function parseForumEvent(payload: Dict, rawEvent: string): ForumEvent {
  const subType = rawEvent
    .replace(/^(OPEN_)?FORUM_/, "")
    .toLowerCase()
    .replace(/_/g, ".");

  return {
    post_type: "notice",
    sub_type: subType,
    raw_event: rawEvent,
    message_type: "forum",
    guild_id: asString(payload.guild_id),
    channel_id: asString(payload.channel_id),
    thread_id: asString((payload.thread_info as Dict | undefined)?.thread_id ?? payload.thread_id) || undefined,
    post_id: asString((payload.post_info as Dict | undefined)?.post_id ?? payload.post_id) || undefined,
    reply_id: asString((payload.reply_info as Dict | undefined)?.reply_id ?? payload.reply_id) || undefined,
    author_id: asString(payload.author_id) || undefined,
    raw: payload,
  };
}

// ============ 注册表 ============

function interactionName(payload: Dict): keyof EventMap {
  switch (payload.scene) {
    case "c2c":
      return "notice.friend.action";
    case "group":
      return "notice.group.action";
    case "guild":
      return "notice.guild.action";
    default:
      return "notice.action";
  }
}

/** 消息里是否 @ 了机器人自己（全量消息模式下平台用 is_you 标记，官方文档未记载）。 */
function isSelfMentioned(payload: Dict): boolean {
  const mentions = payload.mentions;
  return Array.isArray(mentions) && mentions.some((m) => (m as Dict | undefined)?.is_you === true);
}

/** 群消息事件名：被 @ 的并入 `message.group.at`，两种投递模式下行为一致。 */
function groupMessageName(payload: Dict): keyof EventMap {
  return isSelfMentioned(payload) ? "message.group.at" : "message.group";
}

/** 一张表：网关事件名 → 内部事件名 → 解析函数。 */
export const EVENT_REGISTRY: readonly EventRegistration[] = [
  // ── 消息 ──
  {
    gateway: GatewayEvent.DIRECT_MESSAGE_CREATE,
    name: "message.private.direct",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "direct"),
  },
  {
    gateway: GatewayEvent.AT_MESSAGE_CREATE,
    name: "message.guild",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "guild"),
  },
  {
    gateway: GatewayEvent.MESSAGE_CREATE,
    name: "message.guild",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "guild"),
  },
  {
    gateway: GatewayEvent.C2C_MESSAGE_CREATE,
    name: "message.private.friend",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "private"),
  },
  {
    gateway: GatewayEvent.GROUP_AT_MESSAGE_CREATE,
    name: "message.group.at",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "group"),
  },
  {
    gateway: GatewayEvent.GROUP_MESSAGE_CREATE,
    name: "message.group",
    parser: (payload, rawEvent) => parseMessageEvent(payload, rawEvent, "group"),
    resolve: groupMessageName,
  },

  // ── 审核 ──
  {
    gateway: GatewayEvent.MESSAGE_AUDIT_PASS,
    name: "message.audit.pass",
    parser: (payload, rawEvent) => parseAuditEvent(payload, rawEvent, "pass"),
  },
  {
    gateway: GatewayEvent.MESSAGE_AUDIT_REJECT,
    name: "message.audit.reject",
    parser: (payload, rawEvent) => parseAuditEvent(payload, rawEvent, "reject"),
  },

  // ── 互动 ──
  {
    gateway: GatewayEvent.INTERACTION_CREATE,
    name: "notice.action",
    parser: (payload, rawEvent) => parseActionEvent(payload, rawEvent),
    resolve: interactionName,
    also: ["notice.friend.action", "notice.group.action", "notice.guild.action"] as const,
  },

  // ── 好友 ──
  {
    gateway: GatewayEvent.FRIEND_ADD,
    name: "notice.friend.increase",
    parser: (payload, rawEvent) => parseFriendEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.FRIEND_DEL,
    name: "notice.friend.decrease",
    parser: (payload, rawEvent) => parseFriendEvent(payload, rawEvent, "decrease"),
  },
  {
    gateway: GatewayEvent.C2C_MSG_RECEIVE,
    name: "notice.friend.receive_open",
    parser: (payload, rawEvent) => parseFriendEvent(payload, rawEvent, "receive_open"),
  },
  {
    gateway: GatewayEvent.C2C_MSG_REJECT,
    name: "notice.friend.receive_close",
    parser: (payload, rawEvent) => parseFriendEvent(payload, rawEvent, "receive_close"),
  },

  // ── 群聊 ──
  {
    gateway: GatewayEvent.GROUP_ADD_ROBOT,
    name: "notice.group.increase",
    parser: (payload, rawEvent) => parseGroupEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.GROUP_DEL_ROBOT,
    name: "notice.group.decrease",
    parser: (payload, rawEvent) => parseGroupEvent(payload, rawEvent, "decrease"),
  },
  {
    gateway: GatewayEvent.GROUP_MEMBER_ADD,
    name: "notice.group.member.increase",
    parser: (payload, rawEvent) => parseGroupMemberEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.GROUP_MEMBER_REMOVE,
    name: "notice.group.member.decrease",
    parser: (payload, rawEvent) => parseGroupMemberEvent(payload, rawEvent, "decrease"),
  },
  {
    gateway: GatewayEvent.GROUP_JOIN_REQUEST,
    name: "notice.group.join_request",
    parser: (payload, rawEvent) => parseGroupJoinRequestEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.GROUP_MSG_RECEIVE,
    name: "notice.group.receive_open",
    parser: (payload, rawEvent) => parseGroupEvent(payload, rawEvent, "receive_open"),
  },
  {
    gateway: GatewayEvent.GROUP_MSG_REJECT,
    name: "notice.group.receive_close",
    parser: (payload, rawEvent) => parseGroupEvent(payload, rawEvent, "receive_close"),
  },

  // ── 频道 ──
  {
    gateway: GatewayEvent.GUILD_CREATE,
    name: "notice.guild.increase",
    parser: (payload, rawEvent) => parseGuildEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.GUILD_UPDATE,
    name: "notice.guild.update",
    parser: (payload, rawEvent) => parseGuildEvent(payload, rawEvent, "update"),
  },
  {
    gateway: GatewayEvent.GUILD_DELETE,
    name: "notice.guild.decrease",
    parser: (payload, rawEvent) => parseGuildEvent(payload, rawEvent, "decrease"),
  },
  {
    gateway: GatewayEvent.CHANNEL_CREATE,
    name: "notice.channel.increase",
    parser: (payload, rawEvent) => parseChannelEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.CHANNEL_UPDATE,
    name: "notice.channel.update",
    parser: (payload, rawEvent) => parseChannelEvent(payload, rawEvent, "update"),
  },
  {
    gateway: GatewayEvent.CHANNEL_DELETE,
    name: "notice.channel.decrease",
    parser: (payload, rawEvent) => parseChannelEvent(payload, rawEvent, "decrease"),
  },
  {
    gateway: GatewayEvent.AUDIO_OR_LIVE_CHANNEL_MEMBER_ENTER,
    name: "notice.channel.enter",
    parser: (payload, rawEvent) => parseChannelEvent(payload, rawEvent, "enter"),
  },
  {
    gateway: GatewayEvent.AUDIO_OR_LIVE_CHANNEL_MEMBER_EXIT,
    name: "notice.channel.exit",
    parser: (payload, rawEvent) => parseChannelEvent(payload, rawEvent, "exit"),
  },
  {
    gateway: GatewayEvent.GUILD_MEMBER_ADD,
    name: "notice.guild.member.increase",
    parser: (payload, rawEvent) => parseGuildMemberEvent(payload, rawEvent, "increase"),
  },
  {
    gateway: GatewayEvent.GUILD_MEMBER_UPDATE,
    name: "notice.guild.member.update",
    parser: (payload, rawEvent) => parseGuildMemberEvent(payload, rawEvent, "update"),
  },
  {
    gateway: GatewayEvent.GUILD_MEMBER_REMOVE,
    name: "notice.guild.member.decrease",
    parser: (payload, rawEvent) => parseGuildMemberEvent(payload, rawEvent, "decrease"),
  },

  // ── 表态 ──
  {
    gateway: GatewayEvent.MESSAGE_REACTION_ADD,
    name: "notice.reaction.add",
    parser: (payload, rawEvent) => parseReactionEvent(payload, rawEvent, "add"),
  },
  {
    gateway: GatewayEvent.MESSAGE_REACTION_REMOVE,
    name: "notice.reaction.remove",
    parser: (payload, rawEvent) => parseReactionEvent(payload, rawEvent, "remove"),
  },

  // ── 论坛 ──
  {
    gateway: GatewayEvent.FORUM_THREAD_CREATE,
    name: "notice.forum.thread.create",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_THREAD_UPDATE,
    name: "notice.forum.thread.update",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_THREAD_DELETE,
    name: "notice.forum.thread.delete",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_POST_CREATE,
    name: "notice.forum.post.create",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_POST_DELETE,
    name: "notice.forum.post.delete",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_REPLY_CREATE,
    name: "notice.forum.reply.create",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_REPLY_DELETE,
    name: "notice.forum.reply.delete",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.FORUM_PUBLISH_AUDIT_RESULT,
    name: "notice.forum.audit",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_THREAD_CREATE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_THREAD_UPDATE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_THREAD_DELETE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_POST_CREATE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_POST_DELETE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_REPLY_CREATE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
  {
    gateway: GatewayEvent.OPEN_FORUM_REPLY_DELETE,
    name: "notice.forum",
    parser: (payload, rawEvent) => parseForumEvent(payload, rawEvent),
  },
] as const;

const gatewayIndex = new Map<string, EventRegistration>(
  EVENT_REGISTRY.map((entry) => [entry.gateway, entry]),
);

/** 网关事件名 → 内部事件名映射（兼容旧代码）。 */
export const QQEventName: Record<string, string> = Object.fromEntries(
  EVENT_REGISTRY.map((entry) => [entry.gateway, entry.name]),
);

/** 内部事件名 → 解析函数。 */
export const EventParserMap = new Map<string, (payload: Dict, rawEvent: string) => unknown>();
for (const entry of EVENT_REGISTRY) {
  if (!EventParserMap.has(entry.name)) {
    EventParserMap.set(entry.name, entry.parser);
  }
  for (const alias of entry.also ?? []) {
    EventParserMap.set(alias, entry.parser);
  }
}

/** 查询某个网关事件对应的注册项。 */
export function resolveGatewayEvent(gatewayEvent: string): EventRegistration | undefined {
  return gatewayIndex.get(gatewayEvent);
}

/** 判断事件是否由本 SDK 处理。 */
export function isKnownGatewayEvent(gatewayEvent: string): boolean {
  return gatewayIndex.has(gatewayEvent);
}

/**
 * 解析并返回事件（含事件名与额外别名）。
 *
 * @returns `null` 表示未知事件，调用方应按 rawEvent 处理。
 */
export function parseEvent(
  gatewayEvent: string,
  payload: Dict,
): { names: Array<keyof EventMap>; event: unknown } | null {
  const entry = gatewayIndex.get(gatewayEvent);
  if (!entry) return null;

  const event = entry.parser(payload, gatewayEvent);
  const primary = entry.resolve ? entry.resolve(payload) : entry.name;
  const names: Array<keyof EventMap> = [primary];

  if (entry.name !== primary) names.push(entry.name);
  for (const alias of entry.also ?? []) {
    if (!names.includes(alias)) names.push(alias);
  }

  // 祖先事件名由 emit 逐级冒泡覆盖，留着会让父级监听器被触发多次
  const fired = names.filter(
    (name) => !names.some((other) => other !== name && other.startsWith(`${name}.`)),
  );

  return { names: fired, event };
}

/** 判断是否为消息事件。 */
export function isMessageEvent(event: unknown): event is MessageEvent {
  return typeof event === "object" && event !== null && (event as MessageEvent).message_type === "guild"
    ? true
    : typeof event === "object" &&
        event !== null &&
        ["guild", "direct", "group", "private"].includes((event as MessageEvent).message_type);
}

/** 从消息事件提取纯文本。 */
export function messageEventPlainText(event: MessageEvent): string {
  return event.plain_text ?? extractPlainText(event.message);
}
