/**
 * 文件与媒体工具：类型判断、大小限制、文件名清洗。
 */

import { LARGE_FILE_THRESHOLD, MAX_UPLOAD_SIZE } from "../constants.js";
import { MediaFileType } from "../types.js";

/** 依据媒体类型返回单文件上限。 */
export function getMaxUploadSize(fileType: MediaFileType): number {
  switch (fileType) {
    case MediaFileType.IMAGE:
      return 20 * 1024 * 1024;
    case MediaFileType.VIDEO:
      return 200 * 1024 * 1024;
    case MediaFileType.AUDIO:
      return 20 * 1024 * 1024;
    case MediaFileType.FILE:
      return 200 * 1024 * 1024;
    default:
      return MAX_UPLOAD_SIZE;
  }
}

/** 媒体类型 → 中文名称。 */
export function getFileTypeName(fileType: MediaFileType): string {
  switch (fileType) {
    case MediaFileType.IMAGE:
      return "图片";
    case MediaFileType.VIDEO:
      return "视频";
    case MediaFileType.AUDIO:
      return "语音";
    case MediaFileType.FILE:
      return "文件";
    default:
      return "未知";
  }
}

/** 媒体元素类型 → 平台编号。 */
export function mediaTypeFromElement(type: "image" | "video" | "audio"): MediaFileType {
  switch (type) {
    case "image":
      return MediaFileType.IMAGE;
    case "video":
      return MediaFileType.VIDEO;
    case "audio":
      return MediaFileType.AUDIO;
  }
}

/** 清洗文件名，剔除路径与非法字符。 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name;
  // 仅保留可见字符，去掉控制字符与路径分隔符
  const cleaned = base.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_").trim();
  const limited = cleaned.slice(0, 100);
  return limited.length > 0 ? limited : "file";
}

/** 是否应当走分块上传。 */
export function shouldUseChunkedUpload(size: number | null): boolean {
  return size !== null && size >= LARGE_FILE_THRESHOLD;
}

/** 判断字符串是否为 base64 协议数据。 */
export function isBase64Source(value: string): boolean {
  return value.startsWith("base64://") || /^data:[^;,]+;base64,/.test(value);
}

/** 解析 base64 协议数据为 Buffer。 */
export function decodeBase64Source(value: string): Buffer {
  if (value.startsWith("base64://")) {
    return Buffer.from(value.slice("base64://".length), "base64");
  }
  const commaIndex = value.indexOf(",");
  return Buffer.from(commaIndex >= 0 ? value.slice(commaIndex + 1) : value, "base64");
}

/** 判断字符串是否为 http(s) 链接。 */
export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}
