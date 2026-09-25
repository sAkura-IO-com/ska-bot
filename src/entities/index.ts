/**
 * 会话实体：`bot.group(id)` / `bot.user(id)` / `bot.channel(id)` / `bot.guild(id)`。
 *
 * 提供贴近业务语义的链式调用，内部复用服务层。
 */

import type { MessageResponse, UploadMediaResponse, UploadScope } from "../types.js";
import { MediaFileType } from "../types.js";
import type { Sendable } from "../message/elements.js";
import type { Quotable } from "../message/elements.js";
import type { GroupService } from "../services/group.js";
import type { GuildService } from "../services/guild.js";
import type { MenuPanelService } from "../services/menu-panel.js";
import type { BotService } from "../services/bot-service.js";
import type { Dict } from "../utils/object.js";

/** 实体共用的发送能力。 */
export interface EntityContext {
  sendMessage(options: {
    scope: "c2c" | "group" | "channel" | "dm";
    targetId: string;
    message: Sendable;
    source?: Quotable;
  }): Promise<MessageResponse>;
  uploadMedia(options: {
    scope: UploadScope;
    targetId: string;
    fileType: MediaFileType;
    file: string | Buffer;
    fileName?: string;
  }): Promise<UploadMediaResponse>;
  recallMessage(scope: "c2c" | "group" | "channel" | "dm", targetId: string, messageId: string): Promise<void>;
  groupService: GroupService;
  guildService: GuildService;
  menuPanelService: MenuPanelService;
  botService: BotService;
  sendStream(openid: string, chunks: AsyncIterable<string> | Iterable<string>, options?: { msgId?: string; eventId?: string }): Promise<MessageResponse | undefined>;
}

/** 群聊实体。 */
export class Group {
  readonly id: string;

  constructor(private readonly ctx: EntityContext, id: string) {
    this.id = id;
  }

  /** 发送消息。 */
  send(message: Sendable, source?: Quotable): Promise<MessageResponse> {
    return this.ctx.sendMessage({ scope: "group", targetId: this.id, message, source });
  }

  /** 上传媒体。 */
  upload(file: string | Buffer, options: { fileType?: MediaFileType; fileName?: string } = {}): Promise<UploadMediaResponse> {
    return this.ctx.uploadMedia({
      scope: "group",
      targetId: this.id,
      fileType: options.fileType ?? MediaFileType.IMAGE,
      file,
      fileName: options.fileName,
    });
  }

  /** 撤回消息。 */
  recall(messageId: string): Promise<void> {
    return this.ctx.recallMessage("group", this.id, messageId);
  }

  // ── 群管理 ──

  info() {
    return this.ctx.groupService.getInfo(this.id);
  }

  botState() {
    return this.ctx.groupService.getBotState(this.id);
  }

  members() {
    return this.ctx.groupService.getMembers(this.id);
  }

  membersPage(options: { cursor?: string; limit?: number } = {}) {
    return this.ctx.groupService.getMembersPage(this.id, options);
  }

  member(memberOpenid: string) {
    return this.ctx.groupService.getMember(this.id, memberOpenid);
  }

  removeMembers(options: { member_openids: string[]; add_to_member_blacklist?: boolean }) {
    return this.ctx.groupService.removeMembers(this.id, options);
  }

  blacklist(options: { cursor?: string; limit?: number } = {}) {
    return this.ctx.groupService.getBlacklist(this.id, options);
  }

  blockMembers(memberOpenids: string[]) {
    return this.ctx.groupService.blockMembers(this.id, memberOpenids);
  }

  unblockMembers(memberOpenids: string[]) {
    return this.ctx.groupService.unblockMembers(this.id, memberOpenids);
  }

  joinRequests(options: { cursor?: string; limit?: number } = {}) {
    return this.ctx.groupService.getJoinRequests(this.id, options);
  }

  approveJoin(
    memberOpenid: string,
    options: Parameters<GroupService["approveJoinRequest"]>[2],
  ) {
    return this.ctx.groupService.approveJoinRequest(this.id, memberOpenid, options);
  }

  muteSetting() {
    return this.ctx.groupService.getMuteSetting(this.id);
  }

  muteMember(memberOpenid: string, muteExpireAt: string) {
    return this.ctx.groupService.muteMember(this.id, memberOpenid, muteExpireAt);
  }

  unmuteMember(memberOpenid: string) {
    return this.ctx.groupService.unmuteMember(this.id, memberOpenid);
  }

  // ── 指令面板 ──

  panels(options: { cursor?: string; limit?: number } = {}) {
    return this.ctx.menuPanelService.getCommandPanels({ scope: "group", ...options });
  }

  createPanel(panel: Parameters<MenuPanelService["createCommandPanel"]>[0]["panel"], targetType: "all" | "specific" = "specific") {
    return this.ctx.menuPanelService.createCommandPanel({
      scope: "group",
      panel,
      target_type: targetType,
      group_openids: targetType === "specific" ? [this.id] : undefined,
    });
  }

  bindPanel(panelId: string) {
    return this.ctx.menuPanelService.updateCommandPanelTargets(panelId, {
      op: "add",
      group_openids: [this.id],
    });
  }

  unbindPanel(panelId: string) {
    return this.ctx.menuPanelService.updateCommandPanelTargets(panelId, {
      op: "del",
      group_openids: [this.id],
    });
  }
}

/** 单聊用户实体。 */
export class User {
  readonly id: string;

  constructor(private readonly ctx: EntityContext, id: string) {
    this.id = id;
  }

  send(message: Sendable, source?: Quotable): Promise<MessageResponse> {
    return this.ctx.sendMessage({ scope: "c2c", targetId: this.id, message, source });
  }

  upload(file: string | Buffer, options: { fileType?: MediaFileType; fileName?: string } = {}): Promise<UploadMediaResponse> {
    return this.ctx.uploadMedia({
      scope: "c2c",
      targetId: this.id,
      fileType: options.fileType ?? MediaFileType.IMAGE,
      file,
      fileName: options.fileName,
    });
  }

  recall(messageId: string): Promise<void> {
    return this.ctx.recallMessage("c2c", this.id, messageId);
  }

  /** 逐段流式输出（单聊专属能力）。 */
  sendStream(
    chunks: AsyncIterable<string> | Iterable<string>,
    options: { msgId?: string; eventId?: string } = {},
  ): Promise<MessageResponse | undefined> {
    return this.ctx.sendStream(this.id, chunks, options);
  }

  /** 机器人自身与用户的会话信息。 */
  selfInfo(): Promise<Dict> {
    return this.ctx.botService.getSelfInfo() as Promise<Dict>;
  }

  panels(options: { cursor?: string; limit?: number } = {}) {
    return this.ctx.menuPanelService.getCommandPanels({ scope: "c2c", ...options });
  }

  createPanel(panel: Parameters<MenuPanelService["createCommandPanel"]>[0]["panel"], targetType: "all" | "specific" = "specific") {
    return this.ctx.menuPanelService.createCommandPanel({
      scope: "c2c",
      panel,
      target_type: targetType,
      user_openids: targetType === "specific" ? [this.id] : undefined,
    });
  }

  bindPanel(panelId: string) {
    return this.ctx.menuPanelService.updateCommandPanelTargets(panelId, {
      op: "add",
      user_openids: [this.id],
    });
  }

  unbindPanel(panelId: string) {
    return this.ctx.menuPanelService.updateCommandPanelTargets(panelId, {
      op: "del",
      user_openids: [this.id],
    });
  }
}

/** 子频道实体。 */
export class Channel {
  readonly id: string;

  constructor(private readonly ctx: EntityContext, id: string) {
    this.id = id;
  }

  send(message: Sendable, source?: Quotable): Promise<MessageResponse> {
    return this.ctx.sendMessage({ scope: "channel", targetId: this.id, message, source });
  }

  recall(messageId: string): Promise<void> {
    return this.ctx.recallMessage("channel", this.id, messageId);
  }

  info() {
    return this.ctx.guildService.getChannel(this.id);
  }

  listPins() {
    return this.ctx.guildService.getPins(this.id);
  }

  pin(messageId: string) {
    return this.ctx.guildService.pinMessage(this.id, messageId);
  }

  unpin(messageId: string) {
    return this.ctx.guildService.unpinMessage(this.id, messageId);
  }

  schedules(since?: number) {
    return this.ctx.guildService.getSchedules(this.id, since);
  }

  createSchedule(schedule: Parameters<GuildService["createSchedule"]>[1]) {
    return this.ctx.guildService.createSchedule(this.id, schedule);
  }

  threads() {
    return this.ctx.guildService.getThreads(this.id);
  }

  publishThread(title: string, content: string) {
    return this.ctx.guildService.publishThread(this.id, title, content);
  }

  addReaction(messageId: string, emojiId: string, type?: number) {
    return this.ctx.guildService.addReaction(this.id, messageId, emojiId, type);
  }

  removeReaction(messageId: string, emojiId: string, type?: number) {
    return this.ctx.guildService.removeReaction(this.id, messageId, emojiId, type);
  }

  getMessage(messageId: string) {
    return this.ctx.guildService.getChannelMessage(this.id, messageId);
  }

  update(patch: Parameters<GuildService["updateChannel"]>[1]) {
    return this.ctx.guildService.updateChannel(this.id, patch);
  }

  /** 频道消息表态。 */
  reactionUsers(messageId: string, emojiId: string, type?: number) {
    return this.ctx.guildService.getReactionUsers(this.id, messageId, emojiId, type);
  }

  delete() {
    return this.ctx.guildService.deleteChannel(this.id);
  }
}

/** 频道实体。 */
export class Guild {
  readonly id: string;

  constructor(private readonly ctx: EntityContext, id: string) {
    this.id = id;
  }

  info() {
    return this.ctx.guildService.getInfo(this.id);
  }

  channels() {
    return this.ctx.guildService.getChannels(this.id);
  }

  createChannel(channel: Parameters<GuildService["createChannel"]>[1]) {
    return this.ctx.guildService.createChannel(this.id, channel);
  }

  roles() {
    return this.ctx.guildService.getRoles(this.id);
  }

  createRole(role: { name: string; color: number; hoist: 0 | 1 }) {
    return this.ctx.guildService.createRole(this.id, role);
  }

  updateRole(roleId: string, patch: Parameters<GuildService["updateRole"]>[2]) {
    return this.ctx.guildService.updateRole(this.id, roleId, patch);
  }

  deleteRole(roleId: string) {
    return this.ctx.guildService.deleteRole(this.id, roleId);
  }

  members() {
    return this.ctx.guildService.getMembers(this.id);
  }

  member(userId: string) {
    return this.ctx.guildService.getMember(this.id, userId);
  }

  kick(userId: string, options?: { clean?: number; blacklist?: boolean }) {
    return this.ctx.guildService.kickMember(this.id, userId, options);
  }

  mute(options?: { seconds?: number; endTime?: number }) {
    return this.ctx.guildService.muteGuild(this.id, options);
  }

  unmute() {
    return this.ctx.guildService.unmuteGuild(this.id);
  }

  muteMembers(userIds: string[], options?: { seconds?: number; endTime?: number }) {
    return this.ctx.guildService.muteMembers(this.id, userIds, options);
  }

  unmuteMembers(userIds: string[]) {
    return this.ctx.guildService.unmuteMembers(this.id, userIds);
  }

  announce(channelId: string, messageId: string) {
    return this.ctx.guildService.setAnnounce(this.id, channelId, messageId);
  }

  removeAnnounce(messageId: string) {
    return this.ctx.guildService.removeAnnounce(this.id, messageId);
  }

  muteMember(userId: string, options?: { seconds?: number; endTime?: number }) {
    return this.ctx.guildService.muteMember(this.id, userId, options);
  }

  unmuteMember(userId: string) {
    return this.ctx.guildService.unmuteMember(this.id, userId);
  }

  addMemberRole(userId: string, roleId: string, channelId?: string) {
    return this.ctx.guildService.addMemberRole(this.id, userId, roleId, channelId);
  }

  removeMemberRole(userId: string, roleId: string, channelId?: string) {
    return this.ctx.guildService.removeMemberRole(this.id, userId, roleId, channelId);
  }
}

/** 频道私信实体。 */
export class Direct {
  readonly id: string;

  constructor(private readonly ctx: EntityContext, guildId: string) {
    this.id = guildId;
  }

  send(message: Sendable, source?: Quotable): Promise<MessageResponse> {
    return this.ctx.sendMessage({ scope: "dm", targetId: this.id, message, source });
  }

  recall(messageId: string): Promise<void> {
    return this.ctx.recallMessage("dm", this.id, messageId);
  }
}
