/**
 * 消息段工厂 `segment`。
 *
 * 用法与 zhinjs/qq-official-bot 的 `segment` 保持一致：
 * ```ts
 * await group.send([
 *   segment.reply(msg.id),
 *   segment.at(msg.sender.user_id),
 *   segment.text(" 你好"),
 *   segment.image("https://example.com/a.png"),
 * ]);
 * ```
 */

import type {
  ArkElem,
  AtElem,
  AudioElem,
  ButtonElem,
  EmbedElem,
  FaceElem,
  ImageElem,
  KeyboardElem,
  LinkElem,
  MDElem,
  MessageElem,
  ReplyElem,
  TextElem,
  VideoElem,
} from "./elements.js";
import type { Dict } from "../utils/object.js";

/** 按钮构建参数。 */
export interface ButtonOptions {
  /** 按钮唯一标识，回调事件中回传。 */
  id: string;
  /** 按钮文案。 */
  label: string;
  /** 点击后展示的文案，默认与 label 相同。 */
  visitedLabel?: string;
  /** 0 灰色线框、1 蓝色线框。 */
  style?: number;
  /** 0 跳转链接、1 回调、2 指令。 */
  type?: number;
  /** 链接 / 回调数据 / 指令文本。 */
  data?: string;
  /** 权限：0 所有人、1 仅管理员、2 仅指定用户。 */
  permission?: number;
  /** 指令按钮是否带引用回复（仅频道）。 */
  reply?: boolean;
  /** 是否自动发送（仅指令按钮）。 */
  enter?: boolean;
}

/** 消息段工厂。 */
export const segment = {
  /** 文本。 */
  text(text: string): TextElem {
    return { type: "text", data: { text } };
  },

  /** @某人；传入 `all` 表示 @全体成员。 */
  at(userId: string | "all", userName?: string): AtElem {
    return { type: "at", data: { user_id: userId, user_name: userName } };
  },

  /** 系统表情。 */
  face(id: number, text?: string): FaceElem {
    return { type: "face", data: { id, text } };
  },

  /** 图片：本地路径 / base64 / http(s) / Buffer。 */
  image(file: string | Buffer, options?: { url?: string; name?: string }): ImageElem {
    return { type: "image", data: { file, ...options } };
  },

  /** 视频。 */
  video(file: string | Buffer, options?: { url?: string; name?: string }): VideoElem {
    return { type: "video", data: { file, ...options } };
  },

  /** 语音。 */
  audio(file: string | Buffer, options?: { url?: string; name?: string }): AudioElem {
    return { type: "audio", data: { file, ...options } };
  },

  /**
   * Markdown。
   *
   * - 传内容字符串：`segment.markdown("# 标题")`
   * - 传模板 ID + 参数：`segment.markdown("TEMPLATE_ID", [{ key: "k", values: ["v"] }])`
   */
  markdown(
    contentOrTemplateId: string,
    params?: Array<{ key: string; values: string[] }>,
  ): MDElem {
    if (params && params.length > 0) {
      return { type: "markdown", data: { custom_template_id: contentOrTemplateId, params } };
    }
    return { type: "markdown", data: { content: contentOrTemplateId } };
  },

  /** Ark 模板消息。 */
  ark(templateId: number, kv: Array<{ key: string; value: string }>): ArkElem {
    return { type: "ark", data: { template_id: templateId, kv } };
  },

  /** Embed 卡片（仅频道 / 频道私信）。 */
  embed(
    title: string,
    prompt: string,
    thumbnail: Dict = {},
    fields: Array<{ name: string } & Dict> = [],
  ): EmbedElem {
    return { type: "embed", data: { title, prompt, thumbnail, fields } };
  },

  /** 按键（原始数据）。 */
  button(data: Dict): ButtonElem {
    return { type: "button", data };
  },

  /** 频道链接。 */
  link(channelId: string): LinkElem {
    return { type: "link", data: { channel_id: channelId } };
  },

  /** 引用回复。 */
  reply(idOrQuotable: string | { id?: string; event_id?: string }): ReplyElem {
    if (typeof idOrQuotable === "string") {
      return { type: "reply", data: { id: idOrQuotable } };
    }
    return { type: "reply", data: { id: idOrQuotable.id, event_id: idOrQuotable.event_id } };
  },

  /** 引用已有的按钮组模板。 */
  keyboard(id: string): KeyboardElem {
    return { type: "keyboard", data: { id } };
  },

  /**
   * 构建按钮组键盘。
   *
   * ```ts
   * segment.buttons([
   *   [{ id: "b1", label: "按钮一", type: 2, data: "按钮一" }],
   *   [{ id: "b2", label: "链接", type: 0, data: "https://example.com" }],
   * ]);
   * ```
   */
  buttons(rows: ButtonOptions[][]): MessageElem<"button"> {
    return {
      type: "button",
      data: {
        content: {
          rows: rows.map((row) => ({
            buttons: row.map((button) => ({
              id: button.id,
              render_data: {
                label: button.label,
                visited_label: button.visitedLabel ?? button.label,
                style: button.style ?? 0,
              },
              action: {
                type: button.type ?? 2,
                permission: { type: button.permission ?? 0 },
                data: button.data ?? button.label,
                ...(button.reply !== undefined ? { reply: button.reply } : {}),
                ...(button.enter !== undefined ? { enter: button.enter } : {}),
              },
            })),
          })),
        },
      },
    };
  },
};

export type SegmentFactory = typeof segment;

/**
 * 链式消息段构建器（可选语法糖）。
 *
 * ```ts
 * new SegmentBuilder().reply(msgId).at(userId).text(" 你好").build();
 * ```
 */
export class SegmentBuilder {
  private readonly elems: MessageElem[] = [];

  text(content: string): this {
    this.elems.push({ type: "text", data: { text: content } });
    return this;
  }

  at(userId: string | "all"): this {
    this.elems.push({ type: "at", data: { user_id: userId } });
    return this;
  }

  face(id: number): this {
    this.elems.push({ type: "face", data: { id } });
    return this;
  }

  image(file: string | Buffer, options?: { url?: string; name?: string }): this {
    this.elems.push({ type: "image", data: { file, ...options } });
    return this;
  }

  video(file: string | Buffer, options?: { url?: string; name?: string }): this {
    this.elems.push({ type: "video", data: { file, ...options } });
    return this;
  }

  audio(file: string | Buffer, options?: { url?: string; name?: string }): this {
    this.elems.push({ type: "audio", data: { file, ...options } });
    return this;
  }

  markdown(content: string): this {
    this.elems.push({ type: "markdown", data: { content } });
    return this;
  }

  ark(templateId: number, kv: Array<{ key: string; value: string }>): this {
    this.elems.push({ type: "ark", data: { template_id: templateId, kv } });
    return this;
  }

  reply(id: string): this {
    this.elems.push({ type: "reply", data: { id } });
    return this;
  }

  link(channelId: string): this {
    this.elems.push({ type: "link", data: { channel_id: channelId } });
    return this;
  }

  buttons(rows: ButtonOptions[][]): this {
    this.elems.push(segment.buttons(rows));
    return this;
  }

  /** 追加任意消息段。 */
  push(...elems: MessageElem[]): this {
    this.elems.push(...elems);
    return this;
  }

  build(): MessageElem[] {
    return [...this.elems];
  }
}
