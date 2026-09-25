/**
 * 消息段类型定义。
 *
 * 参考 QQ 开放平台消息元素协议，并兼容 zhinjs/qq-official-bot 的
 * `{ type, data }` 消息段结构。
 */

import type { Dict } from "../utils/object.js";

/** 可被引用的消息（回复目标）。 */
export interface Quotable {
  id?: string;
  event_id?: string;
}

export interface MarkdownOptions {
  /** 图片转存失败时是否中断发送，默认 false。 */
  force_verify_image_resource?: boolean;
}

/** 消息段数据映射表。 */
export interface MessageElemMap {
  text: {
    text: string;
  };
  /** @某人；`all` 表示 @全体成员。 */
  at: {
    user_id: "all" | string;
    /** 接收消息时平台下发的昵称。 */
    user_name?: string;
  };
  /** 系统表情，`id` 取值 0~348。 */
  face: {
    id: number;
    /** 接收消息时有效。 */
    text?: string;
  };
  /**
   * 图片。
   * `file` 支持：本地路径、`base64://***`、`data:image/png;base64,***`、http(s) 链接、Buffer。
   */
  image: {
    file: string | Buffer;
    url?: string;
    /** 接收消息时有效。 */
    name?: string;
  };
  video: {
    file: string | Buffer;
    url?: string;
    name?: string;
  };
  audio: {
    file: string | Buffer;
    url?: string;
    name?: string;
  };
  /** Markdown 消息。 */
  markdown:
    | {
        content: string;
        force_verify_image_resource?: boolean;
      }
    | {
        custom_template_id: string;
        params: Array<{ key: string; values: string[] }>;
        force_verify_image_resource?: boolean;
      };
  /** 按钮组（引用模板 ID 时使用）。 */
  keyboard: {
    id: string;
  };
  /** 引用回复。 */
  reply: Quotable;
  /** 频道链接（仅频道消息）。 */
  link: {
    channel_id: string;
  };
  /** 按钮（内置按钮组构建）。 */
  button: Dict;
  /** Ark 模板消息。 */
  ark: {
    template_id: number;
    kv: Array<{ key: string; value: string }>;
  };
  /** Embed 卡片（仅频道 / 频道私信）。 */
  embed: {
    title: string;
    prompt: string;
    thumbnail: Dict;
    fields: Array<{ name: string } & Dict>;
  };
}

export type MessageElemType = keyof MessageElemMap;

/** 消息段。 */
export type MessageElem<T extends MessageElemType = MessageElemType> = {
  type: T;
  data: MessageElemMap[T];
};

export type TextElem = MessageElem<"text">;
export type AtElem = MessageElem<"at">;
export type FaceElem = MessageElem<"face">;
export type ImageElem = MessageElem<"image">;
export type VideoElem = MessageElem<"video">;
export type AudioElem = MessageElem<"audio">;
export type MDElem = MessageElem<"markdown">;
export type KeyboardElem = MessageElem<"keyboard">;
export type ButtonElem = MessageElem<"button">;
export type LinkElem = MessageElem<"link">;
export type ReplyElem = MessageElem<"reply">;
export type ArkElem = MessageElem<"ark">;
export type EmbedElem = MessageElem<"embed">;

/** 可重复出现的消息段。 */
type Repeatable = string | TextElem | FaceElem | LinkElem | AtElem | ButtonElem;

type WithReply<T extends MessageElem> =
  | T
  | [T]
  | [...Repeatable[], T]
  | [T, ...Repeatable[]]
  | [ReplyElem, ...Repeatable[], T]
  | [ReplyElem, ...Repeatable[]];

/** 可发送的消息：字符串、消息段、数组或它们的组合。 */
export type Sendable =
  | Repeatable
  | Repeatable[]
  | WithReply<
      | ImageElem
      | KeyboardElem
      | MDElem
      | ArkElem
      | EmbedElem
      | VideoElem
      | AudioElem
    >;

/** 全部消息段类型联合。 */
export type AnyMessageElem =
  | TextElem
  | AtElem
  | FaceElem
  | ImageElem
  | VideoElem
  | AudioElem
  | MDElem
  | KeyboardElem
  | ButtonElem
  | LinkElem
  | ReplyElem
  | ArkElem
  | EmbedElem;
