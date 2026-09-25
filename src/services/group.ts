/**
 * 群聊体系服务：群信息、成员、黑名单、入群审批、禁言、
 * 入群自动审批策略、自定义菜单与指令面板。
 */

import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { groupRoutes, joinApprovalRoutes } from "../core/routes.js";
import type { Dict, PageOptions } from "./common.js";
import type { Logger } from "../types.js";

/** 群信息。 */
export interface GroupInfo {
  group_openid?: string;
  group_name?: string;
  group_finger_memo?: string;
  group_class_text?: string;
  group_tags?: string[];
  group_member_num?: number;
  [key: string]: unknown;
}

/** 机器人在群内的状态。 */
export interface GroupBotState {
  member_openid?: string;
  joined_at?: string;
  allow_proactive_msg?: boolean;
  recv_msg_setting?: "all" | "only_mention" | "mention_and_context";
  member_role?: "member" | "owner" | "admin";
  [key: string]: unknown;
}

/** 群成员。 */
export interface GroupMemberInfo {
  member_openid?: string;
  username?: string;
  member_role?: "member" | "owner" | "admin";
  bot?: boolean;
  joined_at?: string;
  union_openid?: string;
  [key: string]: unknown;
}

/** 入群申请。 */
export interface GroupJoinRequest {
  join_request_id?: string;
  risk_tips?: string;
  union_openid?: string;
  member_openid?: string;
  username?: string;
  apply_at?: string;
  apply_source?: string;
  invited_by?: string;
  bot?: boolean;
  verify_info?: Dict;
  [key: string]: unknown;
}

/** 黑名单成员。 */
export interface GroupBlacklistUser {
  union_openid?: string;
  member_openid?: string;
  username?: string;
  banned_at?: string;
  bot?: boolean;
  [key: string]: unknown;
}

/** 入群自动审批策略。 */
export interface JoinApprovalStrategy {
  strategy_id?: string;
  group_openids?: string[];
  group_ids?: string[];
  whitelist_user_count?: number;
  is_enable?: "on" | "off";
  expire_at?: string;
  created_at?: string;
  updated_at?: string;
  remark?: string;
  [key: string]: unknown;
}

/** 群聊服务。 */
export class GroupService {
  constructor(
    private readonly client: ApiClient,
    private readonly tokenManager: TokenManager,
    private readonly logger?: Logger,
  ) {}

  private async token(): Promise<string> {
    return this.tokenManager.getAccessToken();
  }

  // ============ 群信息 ============

  /** 获取群信息（白名单能力）。 */
  async getInfo(groupOpenid: string): Promise<GroupInfo> {
    const token = await this.token();
    return this.client.request<GroupInfo>(token, "GET", groupRoutes.info(groupOpenid));
  }

  /** 获取机器人在群内的状态（白名单能力）。 */
  async getBotState(groupOpenid: string): Promise<GroupBotState> {
    const token = await this.token();
    return this.client.request<GroupBotState>(token, "GET", groupRoutes.botState(groupOpenid));
  }

  // ============ 成员 ============

  /** 获取单页群成员。 */
  async getMembersPage(
    groupOpenid: string,
    options: { cursor?: string; limit?: number } = {},
  ): Promise<{ members: GroupMemberInfo[]; next_cursor: string }> {
    const token = await this.token();
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const result = await this.client.request<{ members?: GroupMemberInfo[]; next_cursor?: string }>(
      token,
      "GET",
      `${groupRoutes.members(groupOpenid)}${suffix}`,
    );
    return { members: result.members ?? [], next_cursor: result.next_cursor ?? "" };
  }

  /** 获取全部群成员（自动翻页）。 */
  async getMembers(groupOpenid: string): Promise<GroupMemberInfo[]> {
    const members: GroupMemberInfo[] = [];
    const seen = new Set<string>();
    let cursor = "";

    for (let page = 0; page < 200; page++) {
      const result = await this.getMembersPage(groupOpenid, cursor ? { cursor } : {});
      members.push(...result.members);
      if (!result.next_cursor || seen.has(result.next_cursor)) break;
      seen.add(result.next_cursor);
      cursor = result.next_cursor;
    }

    return members;
  }

  /** 获取单个群成员信息。 */
  async getMember(groupOpenid: string, memberOpenid: string): Promise<GroupMemberInfo> {
    const token = await this.token();
    return this.client.request<GroupMemberInfo>(token, "GET", groupRoutes.member(groupOpenid, memberOpenid));
  }

  /** 批量移除群成员。 */
  async removeMembers(
    groupOpenid: string,
    options: { member_openids: string[]; add_to_member_blacklist?: boolean },
  ): Promise<{ remove_members_result?: string; add_to_member_blacklist_fail_openids?: string[] }> {
    const token = await this.token();
    return this.client.request(token, "POST", groupRoutes.removeMembers(groupOpenid), options);
  }

  // ============ 黑名单 ============

  /** 查询群黑名单。 */
  async getBlacklist(
    groupOpenid: string,
    options: PageOptions = {},
  ): Promise<{ users: GroupBlacklistUser[]; next_cursor: string }> {
    const token = await this.token();
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const result = await this.client.request<{ users?: GroupBlacklistUser[]; next_cursor?: string }>(
      token,
      "GET",
      `${groupRoutes.blacklist(groupOpenid)}${suffix}`,
    );
    return { users: result.users ?? [], next_cursor: result.next_cursor ?? "" };
  }

  /** 增删群黑名单成员。 */
  async updateBlacklist(
    groupOpenid: string,
    options: { op: "add" | "del"; member_openids: string[] },
  ): Promise<{ fail_openids?: string[] }> {
    const token = await this.token();
    return this.client.request(token, "POST", groupRoutes.blacklist(groupOpenid), options);
  }

  /** 拉黑成员。 */
  async blockMembers(groupOpenid: string, memberOpenids: string[]): Promise<{ fail_openids?: string[] }> {
    return this.updateBlacklist(groupOpenid, { op: "add", member_openids: memberOpenids });
  }

  /** 解除拉黑。 */
  async unblockMembers(groupOpenid: string, memberOpenids: string[]): Promise<{ fail_openids?: string[] }> {
    return this.updateBlacklist(groupOpenid, { op: "del", member_openids: memberOpenids });
  }

  // ============ 入群申请 ============

  /** 拉取入群申请列表。 */
  async getJoinRequests(
    groupOpenid: string,
    options: PageOptions = {},
  ): Promise<{ list: GroupJoinRequest[]; next_cursor: string }> {
    const token = await this.token();
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const result = await this.client.request<{ list?: GroupJoinRequest[]; next_cursor?: string }>(
      token,
      "GET",
      `${groupRoutes.joinRequests(groupOpenid)}${suffix}`,
    );
    return { list: result.list ?? [], next_cursor: result.next_cursor ?? "" };
  }

  /** 审批入群申请。 */
  async approveJoinRequest(
    groupOpenid: string,
    memberOpenid: string,
    options: {
      op: "approve" | "decline";
      join_request_id?: string;
      reject_reason?: string;
      add_to_member_blacklist?: boolean;
    },
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(
      token,
      "POST",
      groupRoutes.approveJoinRequest(groupOpenid, memberOpenid),
      options,
    );
  }

  // ============ 禁言 ============

  /** 查询群禁言设置。 */
  async getMuteSetting(groupOpenid: string): Promise<Dict> {
    const token = await this.token();
    return this.client.request<Dict>(token, "GET", groupRoutes.muteSetting(groupOpenid));
  }

  /** 设置群成员禁言。 */
  async setMemberMute(
    groupOpenid: string,
    members: Array<{ op: "add" | "update" | "del"; member_openid: string; mute_expire_at?: string }>,
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "POST", groupRoutes.muteSetting(groupOpenid), { members });
  }

  /** 禁言单个成员。 */
  async muteMember(groupOpenid: string, memberOpenid: string, muteExpireAt: string): Promise<void> {
    return this.setMemberMute(groupOpenid, [
      { op: "add", member_openid: memberOpenid, mute_expire_at: muteExpireAt },
    ]);
  }

  /** 解除单个成员禁言。 */
  async unmuteMember(groupOpenid: string, memberOpenid: string): Promise<void> {
    return this.setMemberMute(groupOpenid, [{ op: "del", member_openid: memberOpenid }]);
  }

  // ============ 入群自动审批策略 ============

  /** 查询自动审批策略列表。 */
  async getJoinApprovalStrategies(
    options: PageOptions = {},
  ): Promise<{ strategies: JoinApprovalStrategy[]; next_cursor: string }> {
    const token = await this.token();
    const query = new URLSearchParams();
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const result = await this.client.request<{ strategies?: JoinApprovalStrategy[]; next_cursor?: string }>(
      token,
      "GET",
      `${joinApprovalRoutes.list()}${suffix}`,
    );
    return { strategies: result.strategies ?? [], next_cursor: result.next_cursor ?? "" };
  }

  /** 创建自动审批策略。 */
  async createJoinApprovalStrategy(options: {
    group_openids?: string[];
    group_ids?: string[];
    is_enable?: "on" | "off";
    expire_at?: string;
    remark?: string;
  }): Promise<{ strategy_id: string; is_enable: string; expire_at: string }> {
    const token = await this.token();
    return this.client.request(token, "POST", joinApprovalRoutes.list(), options);
  }

  /** 修改自动审批策略。 */
  async updateJoinApprovalStrategy(
    strategyId: string,
    options: {
      is_enable?: "on" | "off";
      expire_at?: string;
      group_action?: { op: "add" | "del"; group_openids?: string[]; group_ids?: string[] };
      remark?: string;
    },
  ): Promise<{ is_enable: string; expire_at: string }> {
    const token = await this.token();
    return this.client.request(token, "PATCH", joinApprovalRoutes.detail(strategyId), options);
  }

  /** 删除自动审批策略。 */
  async deleteJoinApprovalStrategy(strategyId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", joinApprovalRoutes.detail(strategyId));
  }

  /** 立即执行一次自动审批策略。 */
  async executeJoinApprovalStrategy(strategyId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "POST", joinApprovalRoutes.execute(strategyId), {});
  }

  /** 增删策略白名单。 */
  async updateJoinApprovalWhitelist(
    strategyId: string,
    options: { op: "add" | "del"; whitelist_users: string[] },
  ): Promise<{ strategy_id: string; whitelist_user_count: number; updated_at: string }> {
    const token = await this.token();
    return this.client.request(token, "POST", joinApprovalRoutes.whitelist(strategyId), options);
  }
}
