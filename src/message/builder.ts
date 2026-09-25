/**
 * 消息构建器：把 `Sendable` 消息段序列转换为平台请求体。
 *
 * 输出包含：
 *   - `messagePayload` — 直接 POST 给平台的消息体
 *   - `filePayload`    — 需要先上传的媒体描述（富媒体场景）
 *   - `brief`          — 便于日志的摘要
 */

import { randomInt } from "../utils/format.js";
import { md5 } from "../utils/crypto.js";
import { isHttpUrl } from "../utils/file.js";
import type {
  AnyMessageElem,
  MessageElem,
  Sendable,
} from "./elements.js";
import { isPlainObject } from "../utils/object.js";
import type { Dict } from "../utils/object.js";
import type { ChatScope } from "../types.js";

/** 平台消息体。 */
export interface MessagePayload {
  msg_seq: number;
  content: string;
  msg_type?: number;
  msg_id?: string;
  event_id?: string;
  message_reference?: { message_id: string };
  image?: string;
  media?: { file_info: string };
  markdown?: Dict;
  keyboard?: Dict;
  ark?: Dict;
  embed?: Dict;
  bot_appid?: string;
  [key: string]: unknown;
}

/** 待上传媒体描述。 */
export interface FilePayload {
  /** 1 图片、2 视频、3 语音、4 文件。 */
  file_type?: number;
  url?: string;
  file_name?: string;
  /** 本地路径 / base64 / Buffer。 */
  file?: string | Buffer;
}

export interface BuildResult {
  messagePayload: MessagePayload;
  filePayload: FilePayload;
  /** 是否含需要上传的媒体。 */
  isFile: boolean;
  /** 文本摘要。 */
  brief: string;
}

export interface BuildOptions {
  appid: string;
  /** 是否为频道 / 频道私信场景。 */
  isChannel?: boolean;
  /** 引用的消息（被动回复时携带）。 */
  source?: { id?: string; event_id?: string };
  /** 是否启用 markdown。 */
  markdownSupport?: boolean;
}

/**
 * 消息构建器。
 *
 * 用法：
 * ```ts
 * const builder = new MessageBuilder({ appid, source: { id: msg.id } });
 * const result = await builder.build([segment.text("hi")]);
 * ```
 */
export class MessageBuilder {
  private readonly options: BuildOptions;
  private messagePayload: MessagePayload;
  private filePayload: FilePayload = {};
  private isFile = false;
  private brief = "";
  private readonly buttons: Dict[] = [];
  /** 是否包含只能在纯文本中渲染的内联标记（@ / 表情 / 频道链接）。 */
  private hasInlineMarkup = false;

  constructor(options: BuildOptions) {
    this.options = options;
    this.messagePayload = {
      msg_seq: randomInt(1, 1_000_000),
      content: "",
    };

    if (options.source?.id) this.messagePayload.msg_id = options.source.id;
    if (options.source?.event_id) this.messagePayload.event_id = options.source.event_id;
  }

  /** 构建最终请求体。 */
  async build(message: Sendable): Promise<BuildResult> {
    await this.processMessage(message);
    this.processButtons();

    // 未显式指定类型时的兜底：
    //   - 纯文本 + 有 markdown 权限 + 不含 @ / 表情 → 转为 markdown（msg_type=2）
    //   - 其余情况按纯文本发送（msg_type=0）
    //
    // 说明：平台的 @ 提及（<qqbot-at-user>）只在 content 文本中渲染，
    // 一旦走 markdown 就会被当作文本原样输出，因此含 @ / 表情的消息
    // 强制保留为文本类型。
    if (this.messagePayload.msg_type === undefined && !this.isFile) {
      const content = this.messagePayload.content;
      const hasInlineMarkup = this.hasInlineMarkup;
      if (
        this.options.markdownSupport &&
        !hasInlineMarkup &&
        content &&
        content.trim().length > 0
      ) {
        this.messagePayload.markdown = { content };
        this.messagePayload.content = "";
        this.messagePayload.msg_type = 2;
      } else {
        this.messagePayload.msg_type = 0;
      }
    }

    return {
      messagePayload: this.messagePayload,
      filePayload: this.filePayload,
      isFile: this.isFile,
      brief: this.brief,
    };
  }

  /** 依次处理字符串模板与消息段对象。 */
  private async processMessage(message: Sendable): Promise<void> {
    const queue: unknown[] = Array.isArray(message) ? [...message] : [message];

    while (queue.length > 0) {
      const item = queue.shift();

      if (typeof item === "string") {
        // 字符串中可能包含 <image,file=...> 之类的模板语法
        queue.unshift(...parseFromTemplate(item));
        continue;
      }

      if (isPlainObject(item) && typeof item.type === "string") {
        await this.processElement(item as AnyMessageElem);
      }
    }
  }

  private async processElement(element: MessageElem): Promise<void> {
    // 各消息段的 data 结构不同，这里统一按宽松结构处理，避免 TS 联合类型收窄问题
    const elem = element as unknown as { type: string; data: Dict };

    switch (elem.type) {
      case "reply":
        this.handleReply(elem.data as { id?: string; event_id?: string });
        break;
      case "at":
        this.handleAt(elem.data as { user_id: "all" | string });
        break;
      case "link":
        this.hasInlineMarkup = true;
        this.messagePayload.content += `<#${elem.data.channel_id}>`;
        this.brief += `<link,channel=${elem.data.channel_id}>`;
        break;
      case "text":
        this.messagePayload.content += String(elem.data.text ?? "");
        this.brief += String(elem.data.text ?? "");
        break;
      case "face":
        this.hasInlineMarkup = true;
        this.messagePayload.content += `<emoji:${elem.data.id}>`;
        this.brief += `<face,id=${elem.data.id}>`;
        break;
      case "image":
      case "audio":
      case "video":
        this.handleMedia(
          elem.type as "image" | "audio" | "video",
          elem.data as { file: string | Buffer; url?: string; name?: string },
        );
        break;
      case "markdown":
        this.handleMarkdown(elem.data as Extract<MessageElem, { type: "markdown" }>["data"]);
        break;
      case "keyboard":
        this.handleKeyboard(elem.data as { id: string });
        break;
      case "button":
        this.buttons.push(elem.data);
        this.brief += `<button>`;
        break;
      case "embed":
        if (!this.options.isChannel) break;
        this.messagePayload.msg_type = 4;
        this.messagePayload.embed = elem.data;
        this.brief += "<embed>";
        break;
      case "ark":
        this.messagePayload.msg_type = 3;
        this.messagePayload.ark = elem.data;
        this.brief += "<ark>";
        break;
      default:
        break;
    }
  }

  private handleReply(data: { id?: string; event_id?: string }): void {
    if (data.event_id) {
      this.messagePayload.event_id = data.event_id;
      this.brief += `<reply,event_id=${data.event_id}>`;
    } else if (data.id) {
      this.messagePayload.msg_id = data.id;
      this.messagePayload.message_reference = { message_id: data.id };
      this.brief += `<reply,id=${data.id}>`;
    }
  }

  private handleAt(data: { user_id: "all" | string }): void {
    this.hasInlineMarkup = true;
    if (data.user_id === "all") {
      this.messagePayload.content += "<qqbot-at-everyone />";
      this.brief += "<at,everyone>";
      return;
    }
    this.messagePayload.content += `<qqbot-at-user id="${data.user_id}" />`;
    this.brief += `<at,user=${data.user_id}>`;
  }

  private handleMedia(
    type: "image" | "audio" | "video",
    data: { file: string | Buffer; url?: string; name?: string },
  ): void {
    const fileType = type === "image" ? 1 : type === "video" ? 2 : 3;

    if (this.options.isChannel) {
      // 频道走 multipart，这里只记录 URL / 文件名，由调用方决定后续处理
      if (data.url) this.messagePayload.image = data.url;
      this.brief += `<${type}:${hashOf(data.file)}>`;
      return;
    }

    this.messagePayload.msg_type = 7;
    this.isFile = true;
    this.filePayload.file_type = fileType;
    this.filePayload.file_name = data.name;

    if (data.url) {
      this.filePayload.url = data.url;
    } else if (typeof data.file === "string" && isHttpUrl(data.file)) {
      this.filePayload.url = data.file;
    } else {
      this.filePayload.file = data.file;
    }

    if (this.options.isChannel) {
      delete this.filePayload.file;
    }

    this.brief += `<${type}:${hashOf(data.file)}>`;
  }

  private handleMarkdown(data: Extract<MessageElem, { type: "markdown" }>["data"]): void {
    const record = data as unknown as Dict & { force_verify_image_resource?: boolean };
    const { force_verify_image_resource: _ignored, ...rest } = record;
    this.messagePayload.markdown = this.options.isChannel ? rest : record;
    this.messagePayload.msg_type = 2;
    const content = typeof record.content === "string" ? record.content : "";
    const label = content
      ? `content=${truncate(content, 40)}`
      : `template_id=${String(record.custom_template_id ?? "")}`;
    this.brief += `<markdown,${label}>`;
  }

  private handleKeyboard(data: { id: string }): void {
    this.messagePayload.msg_type = 2;
    this.messagePayload.keyboard = data;
    this.messagePayload.bot_appid = this.options.appid;
    this.brief += "<keyboard>";
  }

  /** 组装按钮组（每行最多 5 个）。 */
  private processButtons(): void {
    if (this.buttons.length === 0) return;

    // 已经是完整的键盘结构（例如 segment.buttons 产物），直接使用
    const complete = this.buttons.find(
      (button) =>
        typeof button === "object" &&
        button !== null &&
        "content" in button &&
        typeof (button as { content?: unknown }).content === "object",
    );
    if (complete) {
      this.messagePayload.keyboard = { ...complete, bot_appid: this.options.appid };
      if (this.messagePayload.msg_type === undefined) this.messagePayload.msg_type = 2;
      return;
    }

    // 引用已有按钮组模板：形如 { id: "template-id" }，仅含 id
    const templateRef = this.buttons.find(
      (button) =>
        typeof button === "object" &&
        button !== null &&
        typeof button.id === "string" &&
        !("content" in button) &&
        !("render_data" in button) &&
        !("action" in button) &&
        Object.keys(button).length === 1,
    );
    if (templateRef) {
      this.messagePayload.keyboard = { id: templateRef.id, bot_appid: this.options.appid };
      if (this.messagePayload.msg_type === undefined) this.messagePayload.msg_type = 2;
      return;
    }

    const rows: Dict[][] = [];
    let currentRow: Dict[] = [];

    for (const button of this.buttons) {
      const nested = (button as { buttons?: Dict[] }).buttons;
      if (Array.isArray(nested)) {
        if (currentRow.length > 0) {
          rows.push(currentRow);
          currentRow = [];
        }
        rows.push(nested);
        continue;
      }

      if (currentRow.length >= 5) {
        rows.push(currentRow);
        currentRow = [];
      }
      currentRow.push(button);
    }

    if (currentRow.length > 0) rows.push(currentRow);

    this.messagePayload.keyboard = {
      content: { rows: rows.map((row) => ({ buttons: row })) },
      bot_appid: this.options.appid,
    };

    if (this.messagePayload.msg_type === undefined) {
      this.messagePayload.msg_type = 2;
    }
  }
}

/** 便捷函数：一次性构建。 */
export async function buildMessage(message: Sendable, options: BuildOptions): Promise<BuildResult> {
  return new MessageBuilder(options).build(message);
}

/** 解析简化的模板字符串语法：`<image,file=https://...>`。 */
export function parseFromTemplate(template: string): MessageElem[] {
  const result: MessageElem[] = [];
  let cursor = 0;

  while (cursor < template.length) {
    const tagStart = template.indexOf("<", cursor);
    if (tagStart === -1) {
      const text = template.slice(cursor);
      if (text) result.push({ type: "text", data: { text } });
      break;
    }

    if (tagStart > cursor) {
      result.push({ type: "text", data: { text: template.slice(cursor, tagStart) } });
    }

    const tagEnd = template.indexOf(">", tagStart + 1);
    if (tagEnd === -1) {
      result.push({ type: "text", data: { text: template.slice(tagStart) } });
      break;
    }

    const raw = template.slice(tagStart, tagEnd + 1);
    cursor = tagEnd + 1;

    const [type, ...attrParts] = raw.slice(1, -1).split(",");
    const data: Dict = {};
    for (const part of attrParts) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      try {
        data[key] = JSON.parse(value);
      } catch {
        data[key] = value;
      }
    }

    if (isKnownElemType(type)) {
      result.push({ type, data } as MessageElem);
    } else {
      result.push({ type: "text", data: { text: raw } });
    }
  }

  return result;
}

const KNOWN_TYPES = new Set([
  "text",
  "face",
  "at",
  "image",
  "video",
  "audio",
  "markdown",
  "button",
  "link",
  "reply",
  "ark",
  "embed",
  "keyboard",
]);

function isKnownElemType(type: string): boolean {
  return KNOWN_TYPES.has(type);
}

function hashOf(file: string | Buffer): string {
  try {
    return md5(file);
  } catch {
    return "unknown";
  }
}

function truncate(input: string, max: number): string {
  return input.length > max ? `${input.slice(0, max)}...` : input;
}

/** 依据场景判断是否为频道系会话。 */
export function isChannelScope(scope: ChatScope): boolean {
  return scope === "channel" || scope === "dm";
}

/** 构建出站请求体（供服务层复用）。 */
export async function buildOutbound(params: {
  message: Sendable;
  appid: string;
  scope: ChatScope;
  source?: { id?: string; event_id?: string };
  markdownSupport?: boolean;
}): Promise<BuildResult> {
  return buildMessage(params.message, {
    appid: params.appid,
    isChannel: isChannelScope(params.scope),
    source: params.source,
    markdownSupport: params.markdownSupport,
  });
}
