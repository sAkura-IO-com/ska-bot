/**
 * 频道（guild）体系服务：频道、子频道、成员、角色、权限、公告、置顶、
 * 日程、帖子、表态、音频。
 */

import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { channelRoutes, guildRoutes } from "../core/routes.js";
import { ChannelType, EmojiType, ThreadFormat, type ApiBaseInfo, type Dict } from "./common.js";
import type { Logger } from "../types.js";

/** 频道信息。 */
export interface GuildInfo {
  id: string;
  name: string;
  icon?: string;
  owner_id?: string;
  member_count?: number;
  max_members?: number;
  description?: string;
  joined_at?: string;
  [key: string]: unknown;
}

/** 子频道信息。 */
export interface ChannelInfo {
  id: string;
  name: string;
  type: ChannelType | number;
  sub_type?: number;
  position?: number;
  parent_id?: string;
  owner_id?: string;
  private_type?: number;
  speak_permission?: number;
  [key: string]: unknown;
}

/** 频道成员。 */
export interface GuildMemberInfo {
  user?: { id?: string; username?: string; avatar?: string; bot?: boolean };
  nick?: string;
  roles?: string[];
  joined_at?: string;
  [key: string]: unknown;
}

/** 频道角色。 */
export interface GuildRole {
  id: string;
  name: string;
  color: number;
  hoist: number;
  number?: number;
  member_count?: number;
  [key: string]: unknown;
}

/** 日程。 */
export interface ScheduleInfo {
  id?: string;
  name: string;
  description?: string;
  start_timestamp: string;
  end_timestamp: string;
  jump_channel_id: string;
  remind_type: number;
  [key: string]: unknown;
}

/** 帖子。 */
export interface ThreadInfo {
  thread_id?: string;
  title: string;
  content: string;
  date_time?: number;
  [key: string]: unknown;
}

/** 频道服务。 */
export class GuildService {
  constructor(
    private readonly client: ApiClient,
    private readonly tokenManager: TokenManager,
    private readonly logger?: Logger,
  ) {}

  private async token(): Promise<string> {
    return this.tokenManager.getAccessToken();
  }

  // ============ 频道 ============

  /** 获取机器人加入的频道列表（自动翻页）。 */
  async getList(): Promise<GuildInfo[]> {
    const token = await this.token();
    const guilds: GuildInfo[] = [];
    let after = "0";

    for (let page = 0; page < 100; page++) {
      const batch = await this.client.request<GuildInfo[]>(
        token,
        "GET",
        `${guildRoutes.list()}?after=${after}&limit=100`,
      );
      if (!Array.isArray(batch) || batch.length === 0) break;
      guilds.push(...batch);
      if (batch.length < 100) break;
      after = batch[batch.length - 1]?.id ?? "";
      if (!after) break;
    }

    return guilds;
  }

  /** 获取频道详情。 */
  async getInfo(guildId: string): Promise<GuildInfo> {
    const token = await this.token();
    return this.client.request<GuildInfo>(token, "GET", guildRoutes.info(guildId));
  }

  /** 获取频道下的子频道列表。 */
  async getChannels(guildId: string): Promise<ChannelInfo[]> {
    const token = await this.token();
    return this.client.request<ChannelInfo[]>(token, "GET", guildRoutes.channels(guildId));
  }

  // ============ 子频道 ============

  /** 获取子频道详情。 */
  async getChannel(channelId: string): Promise<ChannelInfo> {
    const token = await this.token();
    return this.client.request<ChannelInfo>(token, "GET", channelRoutes.info(channelId));
  }

  /** 创建子频道。 */
  async createChannel(guildId: string, channel: { name: string; type: number; sub_type?: number; position?: number; parent_id?: string; private_type?: number; speak_permission?: number }): Promise<ChannelInfo> {
    const token = await this.token();
    return this.client.request<ChannelInfo>(token, "POST", guildRoutes.channels(guildId), channel);
  }

  /** 修改子频道。 */
  async updateChannel(channelId: string, patch: Partial<Pick<ChannelInfo, "name" | "position" | "parent_id" | "private_type" | "speak_permission">>): Promise<ChannelInfo> {
    const token = await this.token();
    return this.client.request<ChannelInfo>(token, "PATCH", channelRoutes.info(channelId), patch);
  }

  /** 删除子频道。 */
  async deleteChannel(channelId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.info(channelId));
  }

  /** 获取子频道内的单条消息。 */
  async getChannelMessage(channelId: string, messageId: string): Promise<Dict> {
    const token = await this.token();
    return this.client.request<Dict>(token, "GET", channelRoutes.message(channelId, messageId));
  }

  // ============ 成员 ============

  /** 获取频道成员列表（自动翻页）。 */
  async getMembers(guildId: string, after = "0"): Promise<GuildMemberInfo[]> {
    const token = await this.token();
    const members: GuildMemberInfo[] = [];
    let cursor = after;

    for (let page = 0; page < 100; page++) {
      const result = await this.client.request<GuildMemberInfo[]>(
        token,
        "GET",
        `${guildRoutes.members(guildId)}?after=${cursor}&limit=1000`,
      );
      if (!Array.isArray(result) || result.length === 0) break;
      members.push(...result);
      if (result.length < 1000) break;
      const lastId = result[result.length - 1]?.user?.id;
      if (!lastId) break;
      cursor = lastId;
    }

    return members;
  }

  /** 获取频道成员详情。 */
  async getMember(guildId: string, userId: string): Promise<GuildMemberInfo> {
    const token = await this.token();
    return this.client.request<GuildMemberInfo>(token, "GET", guildRoutes.member(guildId, userId));
  }

  /** 踢出频道成员。 */
  async kickMember(
    guildId: string,
    userId: string,
    options: { clean?: number; blacklist?: boolean } = {},
  ): Promise<void> {
    const token = await this.token();
    const query = new URLSearchParams();
    if (options.clean !== undefined) query.set("clean", String(options.clean));
    if (options.blacklist !== undefined) query.set("blacklist", String(options.blacklist));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    await this.client.request(token, "DELETE", `${guildRoutes.member(guildId, userId)}${suffix}`);
  }

  // ============ 禁言 ============

  /** 频道全员禁言。 */
  async muteGuild(guildId: string, options: { seconds?: number; endTime?: number } = {}): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", guildRoutes.mute(guildId), {
      mute_seconds: String(options.seconds ?? 0),
      mute_end_timestamp: String(options.endTime ?? 0),
    });
  }

  /** 解除频道全员禁言。 */
  async unmuteGuild(guildId: string): Promise<void> {
    return this.muteGuild(guildId, { seconds: 0, endTime: 0 });
  }

  /** 批量禁言频道成员。 */
  async muteMembers(
    guildId: string,
    userIds: string[],
    options: { seconds?: number; endTime?: number } = {},
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PATCH", `${guildRoutes.members(guildId)}/mute`, {
      user_ids: userIds,
      mute_seconds: String(options.seconds ?? 0),
      mute_end_timestamp: String(options.endTime ?? 0),
    });
  }

  /** 批量解除频道成员禁言。 */
  async unmuteMembers(guildId: string, userIds: string[]): Promise<void> {
    return this.muteMembers(guildId, userIds, { seconds: 0, endTime: 0 });
  }

  /** 禁言单个频道成员。 */
  async muteMember(
    guildId: string,
    userId: string,
    options: { seconds?: number; endTime?: number } = {},
  ): Promise<void> {
    return this.muteMembers(guildId, [userId], options);
  }

  /** 解除单个频道成员禁言。 */
  async unmuteMember(guildId: string, userId: string): Promise<void> {
    return this.muteMembers(guildId, [userId], { seconds: 0, endTime: 0 });
  }

  // ============ 角色 ============

  /** 获取频道角色列表。 */
  async getRoles(guildId: string): Promise<GuildRole[]> {
    const token = await this.token();
    return this.client.request<GuildRole[]>(token, "GET", guildRoutes.roles(guildId));
  }

  /** 创建频道角色。 */
  async createRole(guildId: string, role: { name: string; color: number; hoist: 0 | 1 }): Promise<GuildRole> {
    const token = await this.token();
    return this.client.request<GuildRole>(token, "POST", guildRoutes.roles(guildId), role);
  }

  /** 修改频道角色。 */
  async updateRole(
    guildId: string,
    roleId: string,
    patch: Partial<Pick<GuildRole, "name" | "color" | "hoist">>,
  ): Promise<GuildRole> {
    const token = await this.token();
    return this.client.request<GuildRole>(token, "PATCH", guildRoutes.role(guildId, roleId), patch);
  }

  /** 删除频道角色。 */
  async deleteRole(guildId: string, roleId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", guildRoutes.role(guildId, roleId));
  }

  /** 为成员添加角色。 */
  async addMemberRole(guildId: string, userId: string, roleId: string, channelId?: string): Promise<void> {
    const token = await this.token();
    await this.client.request(
      token,
      "PUT",
      `/guilds/${guildId}/members/${userId}/roles/${roleId}`,
      channelId ? { id: channelId } : {},
    );
  }

  /** 移除成员角色。 */
  async removeMemberRole(guildId: string, userId: string, roleId: string, channelId?: string): Promise<void> {
    const token = await this.token();
    await this.client.request(
      token,
      "DELETE",
      `/guilds/${guildId}/members/${userId}/roles/${roleId}`,
      channelId ? { data: { id: channelId } } : undefined,
    );
  }

  // ============ 权限 ============

  /** 获取子频道角色权限。 */
  async getRolePermission(channelId: string, roleId: string): Promise<{ channel_id: string; role_id: string; permissions: string }> {
    const token = await this.token();
    return this.client.request(token, "GET", channelRoutes.rolePermission(channelId, roleId));
  }

  /** 修改子频道角色权限。 */
  async updateRolePermission(channelId: string, roleId: string, patch: { add?: string; remove?: string }): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", channelRoutes.rolePermission(channelId, roleId), patch);
  }

  /** 获取子频道成员权限。 */
  async getMemberPermission(channelId: string, userId: string): Promise<{ channel_id: string; user_id: string; permissions: string }> {
    const token = await this.token();
    return this.client.request(token, "GET", channelRoutes.memberPermission(channelId, userId));
  }

  /** 修改子频道成员权限。 */
  async updateMemberPermission(channelId: string, userId: string, patch: { add?: string; remove?: string }): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", channelRoutes.memberPermission(channelId, userId), patch);
  }

  /** 查询频道可申请的高级 API 权限。 */
  async getAccessApis(guildId: string): Promise<Dict[]> {
    const token = await this.token();
    const result = await this.client.request<{ apis?: Dict[] } | Dict[]>(
      token,
      "GET",
      guildRoutes.accessApis(guildId),
    );
    return Array.isArray(result) ? result : (result.apis ?? []);
  }

  /** 申请高级 API 权限。 */
  async applyAccess(guildId: string, channelId: string, api: ApiBaseInfo, desc = ""): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "POST", guildRoutes.applyAccess(guildId), {
      channel_id: channelId,
      api_identify: api,
      desc: desc.slice(0, 70),
    });
  }

  // ============ 公告 ============

  /** 设置子频道公告。 */
  async setAnnounce(guildId: string, channelId: string, messageId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "POST", guildRoutes.announce(guildId), {
      channel_id: channelId,
      message_id: messageId,
    });
  }

  /** 取消子频道公告。 */
  async removeAnnounce(guildId: string, messageId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", guildRoutes.deleteAnnounce(guildId, messageId));
  }

  // ============ 置顶 ============

  /** 获取子频道置顶消息 ID 列表。 */
  async getPins(channelId: string): Promise<string[]> {
    const token = await this.token();
    const result = await this.client.request<{ message_ids?: string[] }>(token, "GET", channelRoutes.pins(channelId));
    return result.message_ids ?? [];
  }

  /** 置顶消息。 */
  async pinMessage(channelId: string, messageId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", channelRoutes.pin(channelId, messageId));
  }

  /** 取消置顶。 */
  async unpinMessage(channelId: string, messageId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.pin(channelId, messageId));
  }

  // ============ 日程 ============

  /** 获取日程列表。 */
  async getSchedules(channelId: string, since?: number): Promise<ScheduleInfo[]> {
    const token = await this.token();
    const query = since !== undefined ? `?since=${since}` : "";
    return this.client.request<ScheduleInfo[]>(token, "GET", `${channelRoutes.schedules(channelId)}${query}`);
  }

  /** 创建日程。 */
  async createSchedule(channelId: string, schedule: Omit<ScheduleInfo, "id">): Promise<ScheduleInfo> {
    const token = await this.token();
    return this.client.request<ScheduleInfo>(token, "POST", channelRoutes.schedules(channelId), { schedule });
  }

  /** 修改日程。 */
  async updateSchedule(channelId: string, scheduleId: string, schedule: Omit<ScheduleInfo, "id">): Promise<ScheduleInfo> {
    const token = await this.token();
    return this.client.request<ScheduleInfo>(token, "PATCH", channelRoutes.schedule(channelId, scheduleId), { schedule });
  }

  /** 删除日程。 */
  async deleteSchedule(channelId: string, scheduleId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.schedule(channelId, scheduleId));
  }

  // ============ 帖子 ============

  /** 获取帖子列表。 */
  async getThreads(channelId: string): Promise<ThreadInfo[]> {
    const token = await this.token();
    const result = await this.client.request<{ threads?: ThreadInfo[] }>(token, "GET", channelRoutes.threads(channelId));
    return result.threads ?? [];
  }

  /** 发布帖子。 */
  async publishThread(
    channelId: string,
    title: string,
    content: string,
    format: ThreadFormat = ThreadFormat.RICH_JSON,
  ): Promise<ThreadInfo> {
    const token = await this.token();
    return this.client.request<ThreadInfo>(token, "POST", channelRoutes.threads(channelId), {
      title,
      content,
      format: format as number,
    });
  }

  /** 删除帖子。 */
  async deleteThread(channelId: string, threadId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.thread(channelId, threadId));
  }

  // ============ 表态 ============

  /** 为消息添加表态。 */
  async addReaction(
    channelId: string,
    messageId: string,
    emojiId: string,
    type: EmojiType = EmojiType.SYSTEM,
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", channelRoutes.reaction(channelId, messageId, type, emojiId));
  }

  /** 删除表态。 */
  async removeReaction(
    channelId: string,
    messageId: string,
    emojiId: string,
    type: EmojiType = EmojiType.SYSTEM,
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.reaction(channelId, messageId, type, emojiId));
  }

  /** 获取表态用户列表（自动翻页）。 */
  async getReactionUsers(
    channelId: string,
    messageId: string,
    emojiId: string,
    type: EmojiType = EmojiType.SYSTEM,
  ): Promise<Dict[]> {
    const token = await this.token();
    const users: Dict[] = [];
    let cookie = "";

    for (let page = 0; page < 100; page++) {
      const query = cookie ? `?cookie=${encodeURIComponent(cookie)}` : "";
      const result = await this.client.request<{ users?: Dict[]; cookie?: string; is_end?: boolean }>(
        token,
        "GET",
        `${channelRoutes.reaction(channelId, messageId, type, emojiId)}${query}`,
      );
      users.push(...(result.users ?? []));
      if (result.is_end || !result.cookie) break;
      cookie = result.cookie;
    }

    return users;
  }

  // ============ 音频 ============

  /** 音频控制。 */
  async controlAudio(channelId: string, action: { audio_url?: string; text?: string; status: number }): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "POST", channelRoutes.audio(channelId), action);
  }

  /** 上麦。 */
  async setMicOnline(channelId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", channelRoutes.mic(channelId));
  }

  /** 下麦。 */
  async setMicOffline(channelId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", channelRoutes.mic(channelId));
  }

  /** 获取频道内机器人自身信息。 */
  async getBotSelf(): Promise<Dict> {
    const token = await this.token();
    return this.client.request<Dict>(token, "GET", "/users/@me");
  }
}
