/**
 * 自定义菜单与指令面板服务。
 *
 * 提供 `menu` / `panel` 两个工厂，用法与 zhinjs/qq-official-bot 一致。
 */

import { ApiClient } from "../core/api-client.js";
import { TokenManager } from "../core/token.js";
import { menuRoutes } from "../core/routes.js";
import type { Dict, PageOptions } from "./common.js";

/** 菜单按钮类型。 */
export type MenuItemType = "switch" | "send_message" | "link" | "menu";
export type SubMenuItemType = "send_message" | "link";
export type PanelScope = "c2c" | "group" | "channel" | "dm";
export type PanelTargetType = "all" | "specific";
export type PanelItemType = "command" | "link";

export interface MenuSwitch {
  switch_id: string;
  default: boolean;
}

export interface SubMenuItem {
  name: string;
  type: SubMenuItemType;
  send_message?: string;
  link?: string;
}

export interface MenuItem {
  name: string;
  type: MenuItemType;
  sub_menu_items?: SubMenuItem[];
  send_message?: string;
  link?: string;
  switch?: MenuSwitch;
}

export interface CustomMenu {
  items: MenuItem[];
}

export interface PanelItem {
  name: string;
  type: PanelItemType;
  desc?: string;
  only_admin?: boolean;
  link?: string;
}

export interface CommandPanel {
  items: PanelItem[];
  remark?: string;
  version?: number;
}

/** 菜单工厂。 */
export const menu = {
  /** 发送消息按钮：点击后把文本填入输入框。 */
  sendMessage(name: string, content: string): SubMenuItem {
    return { name, type: "send_message", send_message: content };
  },

  /** 链接按钮：URL 必须以 https:// 开头。 */
  link(name: string, url: string): SubMenuItem {
    return { name, type: "link", link: url };
  },

  /** 开关按钮。 */
  switch(name: string, switchId: string, enabled = false): MenuItem {
    return { name, type: "switch", switch: { switch_id: switchId, default: enabled } };
  },

  /** 折叠子菜单（最多 5 项，不可再嵌套）。 */
  submenu(name: string, ...items: SubMenuItem[]): MenuItem {
    return { name, type: "menu", sub_menu_items: items };
  },

  /** 组装菜单。 */
  build(...items: MenuItem[]): CustomMenu {
    return { items };
  },
};

/** 指令面板工厂。 */
export const panel = {
  /** 指令项：点击后把 name 填入输入框。 */
  command(name: string, options?: { desc?: string; onlyAdmin?: boolean }): PanelItem {
    const item: PanelItem = { name, type: "command" };
    if (options?.desc !== undefined) item.desc = options.desc;
    if (options?.onlyAdmin !== undefined) item.only_admin = options.onlyAdmin;
    return item;
  },

  /** 链接项。 */
  link(name: string, url: string, options?: { desc?: string; onlyAdmin?: boolean }): PanelItem {
    const item: PanelItem = { name, type: "link", link: url };
    if (options?.desc !== undefined) item.desc = options.desc;
    if (options?.onlyAdmin !== undefined) item.only_admin = options.onlyAdmin;
    return item;
  },

  /** 组装面板。 */
  build(items: PanelItem[], remark?: string): CommandPanel {
    return remark !== undefined ? { items, remark } : { items };
  },
};

/** 菜单与指令面板接口。 */
export class MenuPanelService {
  constructor(
    private readonly client: ApiClient,
    private readonly tokenManager: TokenManager,
  ) {}

  private async token(): Promise<string> {
    return this.tokenManager.getAccessToken();
  }

  // ============ 全局自定义菜单 ============

  /** 查询全局自定义菜单（仅单聊生效）。 */
  async getCustomMenu(): Promise<{ version?: number; menu?: CustomMenu }> {
    const token = await this.token();
    return this.client.request(token, "GET", menuRoutes.customMenu());
  }

  /** 覆盖式修改全局自定义菜单。 */
  async updateCustomMenu(customMenu: CustomMenu): Promise<{ version: number }> {
    const token = await this.token();
    return this.client.request(token, "PUT", menuRoutes.customMenu(), { menu: customMenu });
  }

  // ============ 指令面板 ============

  /** 分页查询指令面板。 */
  async getCommandPanels(
    options: { scope: PanelScope } & PageOptions,
  ): Promise<{ records: Dict[]; next_cursor: string; is_end: boolean }> {
    const token = await this.token();
    const query = new URLSearchParams({ scope: options.scope });
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.limit) query.set("limit", String(options.limit));
    const result = await this.client.request<{ records?: Dict[]; next_cursor?: string; is_end?: boolean }>(
      token,
      "GET",
      `${menuRoutes.panels()}?${query.toString()}`,
    );
    return { records: result.records ?? [], next_cursor: result.next_cursor ?? "", is_end: result.is_end ?? true };
  }

  /** 创建指令面板（上限 20 个）。 */
  async createCommandPanel(options: {
    scope: PanelScope;
    panel: CommandPanel;
    target_type?: PanelTargetType;
    user_openids?: string[];
    group_openids?: string[];
  }): Promise<{ panel_id: string }> {
    const token = await this.token();
    return this.client.request(token, "POST", menuRoutes.panels(), options);
  }

  /** 查询指令面板详情。 */
  async getCommandPanel(panelId: string): Promise<Dict> {
    const token = await this.token();
    return this.client.request(token, "GET", menuRoutes.panel(panelId));
  }

  /** 修改指令面板内容。 */
  async updateCommandPanel(panelId: string, commandPanel: CommandPanel): Promise<{ version: number }> {
    const token = await this.token();
    return this.client.request(token, "PUT", menuRoutes.panel(panelId), { panel: commandPanel });
  }

  /** 删除指令面板。 */
  async deleteCommandPanel(panelId: string): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "DELETE", menuRoutes.panel(panelId));
  }

  /** 增删指令面板关联对象（仅 c2c / group 且 target_type=specific）。 */
  async updateCommandPanelTargets(
    panelId: string,
    options: { op: "add" | "del"; user_openids?: string[]; group_openids?: string[] },
  ): Promise<void> {
    const token = await this.token();
    await this.client.request(token, "PUT", menuRoutes.panelTargets(panelId), options);
  }
}
