/**
 * 服务层公共类型与常量再导出。
 */

export {
  ChannelType,
  ChannelSubType,
  PrivateType,
  SpeakPermission,
  EmojiType,
  AuditType,
  ThreadFormat,
} from "../constants.js";

export type { Dict } from "../utils/object.js";

/** 高级 API 权限申请标识。 */
export interface ApiBaseInfo {
  path: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
}

/** 分页参数。 */
export interface PageOptions {
  cursor?: string;
  limit?: number;
}
