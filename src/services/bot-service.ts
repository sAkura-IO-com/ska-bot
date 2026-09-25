/**
 * 机器人自身相关接口。
 */

import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { botRoutes } from "../core/routes.js";
import type { BotSelfInfo } from "../constants.js";

/** 机器人服务。 */
export class BotService {
  constructor(
    private readonly client: ApiClient,
    private readonly tokenManager: TokenManager,
  ) {}

  private async token(): Promise<string> {
    return this.tokenManager.getAccessToken();
  }

  /** 获取机器人自身信息。 */
  async getSelfInfo(): Promise<BotSelfInfo> {
    const token = await this.token();
    return this.client.request<BotSelfInfo>(token, "GET", botRoutes.self());
  }

  /** 生成添加好友的分享链接。 */
  async generateUrlLink(options: { callback_data?: string } = {}): Promise<{ url: string }> {
    const token = await this.token();
    const result = await this.client.request<{ data?: { url: string }; url?: string }>(
      token,
      "POST",
      botRoutes.generateUrlLink(),
      options,
    );
    return result.data ?? (result as { url: string });
  }
}
