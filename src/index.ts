/**
 * ska-bot —— QQ 官方机器人 Serverless SDK。
 *
 * 设计目标：
 *   - 只支持 Webhook（HTTP 回调）接入，无长驻连接、无守护进程；
 *   - 无状态：任意实例都能处理任意回调，天然水平扩展；
 *   - 零运行时依赖：仅使用 Node 内置模块与全局 fetch；
 *   - 覆盖 QQ 开放平台全部对外能力：消息、媒体、频道、群聊、菜单、事件。
 *
 * 快速开始（Next.js App Router）：
 * ```ts
 * // lib/bot.ts
 * import { Bot } from "ska-bot";
 *
 * export const bot = new Bot({
 *   appid: process.env.QQ_BOT_APPID!,
 *   secret: process.env.QQ_BOT_SECRET!,
 *   markdownSupport: true,
 * });
 *
 * bot.on("message", async (ctx, msg) => {
 *   await msg.reply(`echo: ${msg.content}`);
 * });
 * ```
 *
 * ```ts
 * // app/api/qq/webhook/route.ts
 * import { createNextRouteHandler } from "ska-bot/next";
 * import { bot } from "@/lib/bot";
 *
 * export const runtime = "nodejs";
 * export const dynamic = "force-dynamic";
 * export const POST = createNextRouteHandler(bot);
 * ```
 */

export { Bot } from "./bot.js";
export type {
  BotConfig,
  BotEventMap,
  InteractionContext,
  RawEventContext,
} from "./bot.js";

// ============ 协议常量与类型 ============
export {
  OpCode,
  Intents,
  FULL_INTENTS,
  resolveIntents,
  GatewayEvent,
  ChannelType,
  ChannelSubType,
  PrivateType,
  SpeakPermission,
  EmojiType,
  AuditType,
  ThreadFormat,
  DEFAULT_API_BASE_URL,
  DEFAULT_TOKEN_BASE_URL,
  LARGE_FILE_THRESHOLD,
  MAX_UPLOAD_SIZE,
  MAX_BLOCK_SIZE,
  type IntentName,
  type DataPacket,
  type MessageAudit,
  type BotSelfInfo,
} from "./constants.js";

export {
  MediaFileType,
  MsgType,
  ButtonActionType,
  StreamInputMode,
  StreamInputState,
  StreamContentType,
  type Logger,
  type LogLevel,
  type Credentials,
  type ChatScope,
  type UploadScope,
  type MessageResponse,
  type UploadMediaResponse,
  type UploadPart,
  type UploadPrepareResponse,
  type UploadPrepareHashes,
  type StreamMessageRequest,
  type MediaElementType,
  type InlineKeyboard,
  type KeyboardButton,
  type KeyboardRow,
  type KeyboardButtonAction,
  type KeyboardButtonRenderData,
  type InteractionEvent,
  type OutboundMeta,
} from "./types.js";

export {
  ApiError,
  ValidationError,
  CredentialError,
  UploadDailyLimitExceededError,
  toError,
} from "./errors.js";

export { ConsoleLogger, noopLogger, resolveLogger } from "./logger.js";

// ============ Webhook ============
export { WebhookHandler } from "./webhook/handler.js";
export {
  DEFAULT_TIMESTAMP_TOLERANCE_MS,
  DEFAULT_REPLAY_TTL_MS,
  parseSignatureTimeMs,
  webhookReplayKey,
} from "./webhook/handler.js";
export type {
  RememberEvent,
  WebhookHandlerCallbacks,
  WebhookHandlerOptions,
  WebhookRequest,
  WebhookResponse,
} from "./webhook/handler.js";
export { MemoryReplayCache, DEFAULT_REPLAY_CACHE_SIZE } from "./webhook/replay-cache.js";
export type { WebhookCapable } from "./webhook/portable.js";
export {
  ed25519Sign,
  verifyWebhookSignature,
  signValidationResponse,
  isSafeValidationMaterial,
  PLAIN_TOKEN_PATTERN,
  EVENT_TS_PATTERN,
} from "./webhook/signature.js";

// ============ 核心 ============
export { ApiClient } from "./core/api-client.js";
export type { ApiClientConfig, RequestOptions } from "./core/api-client.js";
export { TokenManager, MemoryTokenStore } from "./core/token.js";
export type { TokenManagerConfig, TokenStore } from "./core/token.js";
export { withRetry, DEFAULT_RETRY_POLICY, UPLOAD_RETRY_POLICY } from "./core/retry.js";
export type { RetryPolicy } from "./core/retry.js";

// ============ 存储 ============
export { MemoryKVStore } from "./storage/kv-store.js";
export type { KVStore, KVStoreWithKeys } from "./storage/kv-store.js";

// ============ 消息段 ============
export { segment, SegmentBuilder } from "./message/segment.js";
export type {
  Sendable,
  MessageElem,
  MessageElemMap,
  MessageElemType,
  TextElem,
  AtElem,
  FaceElem,
  ImageElem,
  VideoElem,
  AudioElem,
  MDElem,
  ArkElem,
  EmbedElem,
  ButtonElem,
  LinkElem,
  ReplyElem,
  KeyboardElem,
  Quotable,
  MarkdownOptions,
} from "./message/elements.js";

export { MessageBuilder, buildMessage, buildOutbound } from "./message/builder.js";
export type { BuildResult, MessagePayload, FilePayload } from "./message/builder.js";

export { parseMessage, extractPlainText } from "./message/parser.js";

// ============ 事件 ============
export {
  EVENT_REGISTRY,
  resolveGatewayEvent,
  EventParserMap,
  parseEvent,
  QQEventName,
} from "./events/registry.js";
export type { EventRegistration, ResolvedEvent } from "./events/registry.js";
export * from "./events/types.js";

// ============ 中间件 ============
export { runMiddlewareChain, createMiddlewareContext } from "./middleware/types.js";
export type { Middleware, MiddlewareContext } from "./middleware/types.js";
export {
  errorHandler,
  messageFilter,
  contentSanitizer,
  rateLimiter,
  concurrencyGuard,
  accessPolicy,
  mentionGate,
  quoteRef,
  historyBuffer,
  envelopeFormatter,
  typingIndicator,
  slashCommand,
} from "./middleware/builtin.js";
export type {
  ErrorHandlerOptions,
  MessageFilterOptions,
  ContentSanitizerOptions,
  RateLimiterOptions,
  ConcurrencyGuardOptions,
  AccessPolicyOptions,
  MentionGateOptions,
  QuoteRefOptions,
  HistoryBufferOptions,
  EnvelopeFormatterOptions,
  TypingIndicatorOptions,
  SlashCommandOptions,
  ParsedCommand,
} from "./middleware/builtin.js";

// ============ 服务（高级用法） ============
export { MessageApi } from "./services/messages.js";
export type { SendOptions } from "./services/messages.js";
export { MediaApi } from "./services/media.js";
export type { UploadSource, UploadOptions } from "./services/media.js";
export { ChunkedMediaApi } from "./services/media-chunked.js";
export type { ChunkedSource, ChunkedUploadOptions } from "./services/media-chunked.js";
export { GuildService } from "./services/guild.js";
export type {
  GuildInfo,
  ChannelInfo,
  GuildMemberInfo,
  GuildRole,
  ScheduleInfo,
  ThreadInfo,
} from "./services/guild.js";
export { GroupService } from "./services/group.js";
export type {
  GroupInfo,
  GroupBotState,
  GroupMemberInfo,
  GroupJoinRequest,
  GroupBlacklistUser,
  JoinApprovalStrategy,
} from "./services/group.js";
export { MenuPanelService, menu, panel } from "./services/menu-panel.js";
export type {
  CustomMenu,
  MenuItem,
  SubMenuItem,
  CommandPanel,
  PanelItem,
  PanelScope,
  MenuItemType,
  PanelItemType,
} from "./services/menu-panel.js";
export { BotService } from "./services/bot-service.js";
export type { ApiBaseInfo, PageOptions } from "./services/common.js";

// ============ 流式会话 ============
export { StreamSession } from "./streaming.js";
export type { StreamSessionOptions } from "./streaming.js";

// ============ 上传缓存 ============
export { UploadCache } from "./utils/upload-cache.js";

// ============ 工具 ============
export {
  formatErrorMessage,
  formatFileSize,
  getNextMsgSeq,
  allocateMsgSeq,
  sleep,
  compact,
} from "./utils/format.js";
export {
  getMaxUploadSize,
  getFileTypeName,
  mediaTypeFromElement,
  sanitizeFileName,
  shouldUseChunkedUpload,
  isBase64Source,
  decodeBase64Source,
  isHttpUrl,
} from "./utils/file.js";
export { parseFromTemplate, isChannelScope } from "./message/builder.js";

// ============ 实体（链式 API） ============
export { User, Group, Channel, Guild, Direct } from "./entities/index.js";
export type { EntityContext } from "./entities/index.js";
