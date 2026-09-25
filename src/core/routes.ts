/**
 * 路由模板：统一 C2C / 群聊 / 频道 / 私信的路径构造。
 */

import type { ChatScope, UploadScope } from "../types.js";

/** 消息发送路径。 */
export function messagePath(scope: ChatScope, targetId: string): string {
  switch (scope) {
    case "c2c":
      return `/v2/users/${targetId}/messages`;
    case "group":
      return `/v2/groups/${targetId}/messages`;
    case "channel":
      return `/channels/${targetId}/messages`;
    case "dm":
      return `/dms/${targetId}/messages`;
  }
}

/** 富媒体上传路径（仅 c2c / group）。 */
export function mediaUploadPath(scope: UploadScope, targetId: string): string {
  return scope === "c2c" ? `/v2/users/${targetId}/files` : `/v2/groups/${targetId}/files`;
}

/** 分块上传初始化路径。 */
export function uploadPreparePath(scope: UploadScope, targetId: string): string {
  return scope === "c2c"
    ? `/v2/users/${targetId}/upload_prepare`
    : `/v2/groups/${targetId}/upload_prepare`;
}

/** 分块上传分片完成路径。 */
export function uploadPartFinishPath(scope: UploadScope, targetId: string): string {
  return scope === "c2c"
    ? `/v2/users/${targetId}/upload_part_finish`
    : `/v2/groups/${targetId}/upload_part_finish`;
}

/** 分块上传完成路径（与上传路径一致）。 */
export function uploadCompletePath(scope: UploadScope, targetId: string): string {
  return mediaUploadPath(scope, targetId);
}

/** C2C 流式消息路径。 */
export function streamMessagePath(openid: string): string {
  return `/v2/users/${openid}/stream_messages`;
}

/** 交互事件应答路径。 */
export function interactionPath(interactionId: string): string {
  return `/interactions/${interactionId}`;
}

/** 频道（guild）相关路径。 */
export const guildRoutes = {
  list: () => "/users/@me/guilds",
  info: (guildId: string) => `/guilds/${guildId}`,
  channels: (guildId: string) => `/guilds/${guildId}/channels`,
  roles: (guildId: string) => `/guilds/${guildId}/roles`,
  role: (guildId: string, roleId: string) => `/guilds/${guildId}/roles/${roleId}`,
  members: (guildId: string) => `/guilds/${guildId}/members`,
  member: (guildId: string, memberId: string) => `/guilds/${guildId}/members/${memberId}`,
  mute: (guildId: string) => `/guilds/${guildId}/mute`,
  muteMembers: (guildId: string) => `/guilds/${guildId}/members/mute`,
  kickMember: (guildId: string, memberId: string) => `/guilds/${guildId}/members/${memberId}`,
  accessApis: (guildId: string) => `/guilds/${guildId}/api_permission`,
  applyAccess: (guildId: string) => `/guilds/${guildId}/api_permission/demand`,
  announce: (guildId: string) => `/guilds/${guildId}/announces`,
  deleteAnnounce: (guildId: string, messageId: string) => `/guilds/${guildId}/announces/${messageId}`,
};

/** 子频道相关路径。 */
export const channelRoutes = {
  info: (channelId: string) => `/channels/${channelId}`,
  messages: (channelId: string) => `/channels/${channelId}/messages`,
  message: (channelId: string, messageId: string) => `/channels/${channelId}/messages/${messageId}`,
  pins: (channelId: string) => `/channels/${channelId}/pins`,
  pin: (channelId: string, messageId: string) => `/channels/${channelId}/pins/${messageId}`,
  rolePermission: (channelId: string, roleId: string) =>
    `/channels/${channelId}/roles/${roleId}/permissions`,
  memberPermission: (channelId: string, memberId: string) =>
    `/channels/${channelId}/members/${memberId}/permissions`,
  schedules: (channelId: string) => `/channels/${channelId}/schedules`,
  schedule: (channelId: string, scheduleId: string) =>
    `/channels/${channelId}/schedules/${scheduleId}`,
  threads: (channelId: string) => `/channels/${channelId}/threads`,
  thread: (channelId: string, threadId: string) => `/channels/${channelId}/threads/${threadId}`,
  audio: (channelId: string) => `/channels/${channelId}/audio`,
  mic: (channelId: string) => `/channels/${channelId}/mic`,
  reaction: (channelId: string, messageId: string, type: number, id: string) =>
    `/channels/${channelId}/messages/${messageId}/reactions/${type}/${id}`,
};

/** 群聊相关路径。 */
export const groupRoutes = {
  info: (groupId: string) => `/v2/groups/${groupId}/info`,
  botState: (groupId: string) => `/v2/groups/${groupId}/bot_state`,
  members: (groupId: string) => `/v2/groups/${groupId}/members`,
  member: (groupId: string, memberId: string) => `/v2/groups/${groupId}/members/${memberId}`,
  removeMembers: (groupId: string) => `/v2/groups/${groupId}/batch_remove_members`,
  blacklist: (groupId: string) => `/v2/groups/${groupId}/member_blacklist`,
  joinRequests: (groupId: string) => `/v2/groups/${groupId}/join_request_list`,
  approveJoinRequest: (groupId: string, memberId: string) =>
    `/v2/groups/${groupId}/approval_join_request/${memberId}`,
  muteSetting: (groupId: string) => `/v2/groups/${groupId}/restrict_chat_setting`,
};

/** 机器人自身相关路径。 */
export const botRoutes = {
  self: () => "/users/@me",
  generateUrlLink: () => "/v2/generate_url_link",
};

/** 菜单与指令面板路径。 */
export const menuRoutes = {
  customMenu: () => "/v2/menu",
  panels: () => "/v2/panels",
  panel: (panelId: string) => `/v2/panels/${panelId}`,
  panelTargets: (panelId: string) => `/v2/panels/${panelId}/target`,
};

/** 入群自动审批策略路径。 */
export const joinApprovalRoutes = {
  list: () => "/v2/groups/join_approval_strategy",
  detail: (strategyId: string) => `/v2/groups/join_approval_strategy/${strategyId}`,
  execute: (strategyId: string) => `/v2/groups/join_approval_strategy/${strategyId}/execute`,
  whitelist: (strategyId: string) => `/v2/groups/join_approval_strategy/${strategyId}/whitelist_users`,
};

/** 频道私信会话路径。 */
export const dmRoutes = {
  create: () => "/users/@me/dms",
  messages: (guildId: string) => `/dms/${guildId}/messages`,
  message: (guildId: string, messageId: string) => `/dms/${guildId}/messages/${messageId}`,
};
