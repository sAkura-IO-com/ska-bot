/**
 * 入站消息解析：把平台下发的 content / attachments 还原为消息段数组。
 *
 * 平台在 content 中使用类 XML 标记表达富元素，例如：
 *   - `<@!123456>`         → @某人
 *   - `<@everyone>`        → @全体成员
 *   - `<emoji:4>`          → 系统表情
 *   - `<faceType=1,faceId=2>` → 表情
 *   - `<#123456>`          → 子频道链接
 */

import type { MessageElem, Sendable } from "./elements.js";
import type { Dict } from "../utils/object.js";
import { trimQuote } from "../utils/object.js";

/** 平台附件。 */
export interface RawAttachment {
  content_type?: string;
  url?: string;
  filename?: string;
  height?: number;
  width?: number;
  size?: number;
  /** 语音消息的 wav 地址。 */
  voice_wav_url?: string;
  /** 语音转文字结果。 */
  asr_refer_text?: string;
}

export interface ParseOptions {
  /** 消息正文。 */
  content?: string;
  /** 引用的消息。 */
  messageReference?: { message_id?: string };
  /** 附件列表（会被消费，调用方对象中该字段会被删除）。 */
  attachments?: RawAttachment[];
  /** @ 列表，用于把 `<@!id>` 还原为昵称；`is_you` 的项会被整段剥掉。 */
  mentions?: Array<{
    id?: string;
    username?: string;
    user_openid?: string;
    member_openid?: string;
    is_you?: boolean;
  }>;
}

export interface ParseResult {
  /** 消息段数组。 */
  elements: MessageElem[];
  /** 便于日志的简短摘要。 */
  brief: string;
  /** 还原后的纯文本。 */
  plainText: string;
}

/**
 * 解析平台消息为消息段。
 *
 * 与 zhinjs/qq-official-bot 的 `Message.parse` 保持一致的语义：
 * 先处理引用，再逐段切分文本与富元素，最后追加附件。
 */
export function parseMessage(payload: ParseOptions): ParseResult {
  const elements: MessageElem[] = [];
  let brief = "";
  let plainText = "";

  let template = (payload.content ?? "").trimStart();

  if (payload.messageReference?.message_id) {
    elements.push({ type: "reply", data: { id: payload.messageReference.message_id } });
    brief += `<reply,id=${payload.messageReference.message_id}>`;
  }

  const regex = /("[^"]*?"|'[^']*?'|`[^`]*?`|“[^”]*?”|‘[^’]*?’|<[^>]+?>)/;

  while (template.length > 0) {
    const match = template.match(regex)?.[0];
    if (!match) {
      // 剩余部分没有任何富元素，整体作为文本
      elements.push({ type: "text", data: { text: template } });
      brief += template;
      plainText += template;
      break;
    }

    const index = template.indexOf(match);
    const prevText = template.slice(0, index);
    if (prevText) {
      elements.push({ type: "text", data: { text: prevText } });
      brief += prevText;
      plainText += prevText;
    }

    template = template.slice(index + match.length);

    if (!match.startsWith("<")) {
      elements.push({ type: "text", data: { text: match } });
      brief += match;
      plainText += match;
      continue;
    }

    const parsed = parseTag(match, payload.mentions);
    if (parsed) {
      if (parsed.element) elements.push(parsed.element);
      brief += parsed.brief;
      plainText += parsed.plain;
      // 自 @ 被剥掉后吃掉平台残留的一个空格，与艾特模式（content 已剥 @ 且 trimStart）对齐
      if (parsed.element === null && template.startsWith(" ")) template = template.slice(1);
    } else {
      elements.push({ type: "text", data: { text: match } });
      brief += match;
      plainText += match;
    }
  }

  // 附件
  if (payload.attachments && payload.attachments.length > 0) {
    for (const attachment of payload.attachments) {
      const contentType = attachment.content_type ?? "";
      const [type] = contentType.split("/");
      const url = attachment.url && !attachment.url.startsWith("http") ? `https://${attachment.url}` : attachment.url;
      const data: Dict = { ...attachment, url };
      delete data.content_type;

      if (typeof data.filename === "string") {
        data.name = data.filename;
        delete data.filename;
      }

      if (type === "image") {
        elements.push({ type: "image", data: data as { file: string } as never });
      } else if (type === "video") {
        elements.push({ type: "video", data: data as never });
      } else if (type === "audio" || type === "voice") {
        elements.push({ type: "audio", data: data as never });
      } else if (type === "file") {
        elements.push({ type: "text", data: { text: `[文件] ${String(data.name ?? "")}` } });
        plainText += `[文件] ${String(data.name ?? "")}`;
      } else {
        elements.push({
          type: "text",
          data: { text: `[附件] ${url ?? ""}` },
        });
        plainText += `[附件] ${url ?? ""}`;
      }

      brief += `<${type},url=${url ?? ""}>`;
    }
  }

  return { elements, brief, plainText };
}

interface ParsedTag {
  /** null = 该标记被有意丢弃（如对机器人自己的 @）。 */
  element: MessageElem | null;
  brief: string;
  plain: string;
}

function parseTag(
  match: string,
  mentions: ParseOptions["mentions"],
): ParsedTag | null {
  const inner = match.slice(1, -1);

  // <@!123456> / <@123456> / <@everyone>
  if (inner.startsWith("@")) {
    const rawId = inner.startsWith("@!") ? inner.slice(2) : inner.slice(1);
    if (rawId === "everyone") {
      return {
        element: { type: "at", data: { user_id: "all" } },
        brief: "<at,everyone>",
        plain: "@全体成员 ",
      };
    }
    const mention = mentions?.find(
      (m) => m.id === rawId || m.member_openid === rawId || m.user_openid === rawId,
    );
    if (mention?.is_you) {
      // 对机器人自己的 @：艾特模式下平台已从 content 剥掉，这里对齐同一语义
      return { element: null, brief: "<at,self-stripped>", plain: "" };
    }
    const name = mention?.username ?? rawId;
    return {
      element: { type: "at", data: { user_id: rawId, user_name: name } },
      brief: `<at,user=${rawId}>`,
      plain: `@${name} `,
    };
  }

  // <emoji:4>
  if (/^[a-z]+:\d+$/.test(inner)) {
    const [kind, idText] = inner.split(":");
    if (kind === "emoji") {
      return {
        element: { type: "face", data: { id: Number(idText) } },
        brief: `<face,id=${idText}>`,
        plain: "",
      };
    }
  }

  // <faceType=1,faceId=2>
  if (inner.startsWith("faceType")) {
    const attrs = parseAttrs(inner);
    const id = Number(attrs.faceId ?? attrs.id ?? 0);
    return {
      element: { type: "face", data: { id } },
      brief: `<face,id=${id}>`,
      plain: "",
    };
  }

  // <#channel_id>
  if (inner.startsWith("#")) {
    const channelId = inner.slice(1);
    return {
      element: { type: "link", data: { channel_id: channelId } },
      brief: `<link,channel=${channelId}>`,
      plain: `#${channelId}`,
    };
  }

  // <img src="..."> / <image src="...">
  if (inner.startsWith("img ") || inner.startsWith("image ")) {
    const attrs = parseAttrs(inner.slice(inner.indexOf(" ") + 1));
    const src = String(attrs.src ?? attrs.url ?? "");
    if (src) {
      return {
        element: { type: "image", data: { file: src, url: src } },
        brief: `<image,url=${src}>`,
        plain: "",
      };
    }
  }

  // 其他 <type,attr=value> 形式
  const [type, ...attrParts] = inner.split(",");
  const knownTypes = ["text", "face", "at", "image", "video", "audio", "markdown", "button", "link", "reply", "ark", "embed"];
  if (!knownTypes.includes(type)) return null;

  const data: Dict = {};
  for (const part of attrParts) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    data[key] = trimQuote(part.slice(eq + 1));
  }

  return {
    element: { type: type as MessageElem["type"], data } as MessageElem,
    brief: `<${type},${attrParts.join(",")}>`,
    plain: "",
  };
}

function parseAttrs(input: string): Dict {
  const result: Dict = {};
  for (const part of input.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    result[key] = trimQuote(part.slice(eq + 1));
  }
  return result;
}

/** 提取纯文本（剔除所有富元素）。 */
export function extractPlainText(elements: MessageElem[]): string {
  let text = "";
  for (const elem of elements) {
    if (elem.type === "text") {
      text += (elem.data as { text: string }).text;
    } else if (elem.type === "at") {
      const data = elem.data as { user_id: string; user_name?: string };
      text += data.user_id === "all" ? "@全体成员 " : `@${data.user_name ?? data.user_id} `;
    }
  }
  return text.trim();
}

/** 从消息段中取出第一个指定类型的段。 */
export function findElement<T extends MessageElem["type"]>(
  elements: MessageElem[],
  type: T,
): Extract<MessageElem, { type: T }> | undefined {
  return elements.find((elem) => elem.type === type) as Extract<MessageElem, { type: T }> | undefined;
}

/** 判断消息段序列中是否包含指定类型。 */
export function hasElementType(elements: MessageElem[], type: MessageElem["type"]): boolean {
  return elements.some((elem) => elem.type === type);
}

/** 标准化为数组形式。 */
export function toArray(message: Sendable): MessageElem[] {
  return Array.isArray(message) ? (message as MessageElem[]) : [message as MessageElem];
}
