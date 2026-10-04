/**
 * Bot 门面 —— 本 SDK 的核心入口。
 *
 * 职责：
 *   1. 组装各服务（消息 / 媒体 / 频道 / 群聊 / 菜单）；
 *   2. 处理 Webhook 回调（验签 → 解析 → 中间件 → 事件派发）；
 *   3. 提供统一的消息发送与事件订阅接口。
 *
 * 设计约束（Serverless）：
 *   - 不建立任何长连接，不启动定时器；
 *   - 不在模块级别持有可变全局状态（服务实例挂在 Bot 上）；
 *   - token 与上传缓存可注入外部存储以便跨实例复用。
 */

import { ApiClient } from "./core/api-client.js";
import { TokenManager } from "./core/token.js";
import type { TokenStore } from "./core/token.js";
import { MessageApi } from "./services/messages.js";
import { MediaApi } from "./services/media.js";
import { ChunkedMediaApi } from "./services/media-chunked.js";
import { GuildService } from "./services/guild.js";
import { GroupService } from "./services/group.js";
import { MenuPanelService } from "./services/menu-panel.js";
import { BotService } from "./services/bot-service.js";
import { segment } from "./message/segment.js";
import { MessageBuilder } from "./message/builder.js";
import type { Sendable } from "./message/elements.js";
import { createMiddlewareContext, runMiddlewareChain } from "./middleware/types.js";
import type { Middleware } from "./middleware/types.js";
import { resolveLogger } from "./logger.js";
import { UploadCache } from "./utils/upload-cache.js";
import { MediaFileType } from "./types.js";
import type { Logger, LogLevel, MessageResponse, UploadMediaResponse } from "./types.js";
import { resolveIntents, LARGE_FILE_THRESHOLD, Intents } from "./constants.js";
import type { IntentName } from "./constants.js";
import { parseEvent } from "./events/registry.js";
import type { ActionEvent, EventMap, MessageEvent } from "./events/types.js";
import { WebhookHandler } from "./webhook/handler.js";
import type {
  RememberEvent,
  WebhookHandlerOptions,
  WebhookRequest,
  WebhookResponse,
} from "./webhook/handler.js";
import type { WebhookCapable } from "./webhook/portable.js";
import { User, Group, Channel, Guild, Direct } from "./entities/index.js";
import type { EntityContext } from "./entities/index.js";
import type { Quotable } from "./message/elements.js";
import { toError } from "./errors.js";
import { formatErrorMessage } from "./utils/format.js";
import { StreamSession } from "./streaming.js";
import type { Dict } from "./utils/object.js";

/** Bot 配置。 */
export interface BotConfig {
  /** 机器人 AppID。 */
  appid: string;
  /** 机器人 AppSecret。 */
  secret: string;
  /** 是否具备 Markdown 权限；开启后 `sendText` 自动走 Markdown。默认 false。 */
  markdownSupport?: boolean;
  /** 日志器：可传 `Logger` 对象或级别字符串；默认静默。 */
  logger?: Logger | LogLevel | false;
  /** 覆盖 API 根地址（测试用）。 */
  apiBaseUrl?: string;
  /** 覆盖 token 服务地址。 */
  tokenBaseUrl?: string;
  /** 订阅的 intent 名称列表。 */
  intents?: IntentName[];
  /** token 外部缓存（跨实例共享）。 */
  tokenStore?: TokenStore;
  /** 上传结果缓存。 */
  uploadCache?: UploadCache;
  /** 跳过签名校验（仅本地调试）。开启后也会跳过时间戳新鲜度检查。 */
  skipSignatureVerify?: boolean;
  /**
   * `op:0` 签名时间戳允许的偏差（毫秒）。默认 ±5 分钟。
   * 传 `false` 或 `0` 关闭。见 {@link WebhookHandlerOptions.timestampToleranceMs}。
   */
  timestampToleranceMs?: WebhookHandlerOptions["timestampToleranceMs"];
  /**
   * 事件去重 TTL（毫秒）。默认至少 10 分钟，且不会短于时间戳窗口。
   * 重复事件仍回 `op:12` ACK，只跳过分发。传 `false` 或 `0` 关闭。
   * 见 {@link WebhookHandlerOptions.replayTtlMs}。
   */
  replayTtlMs?: WebhookHandlerOptions["replayTtlMs"];
  /** 进程内去重 LRU 容量。默认 2048。 */
  replayCacheSize?: number;
  /**
   * 替换内置去重。返回 `true` 表示首次见到该键。
   * 多实例请注入共享存储实现。
   */
  rememberEvent?: RememberEvent;
  /** 请求超时。 */
  timeoutMs?: number;
}

/** 互动事件上下文。 */
export interface InteractionContext {
  bot: Bot;
  event: ActionEvent;
  state: Dict;
  /** 便捷应答方法。 */
  reply: (code?: number) => Promise<void>;
}

/** 原始事件上下文。 */
export interface RawEventContext {
  bot: Bot;
  /** 网关事件名。 */
  eventType: string;
  /** 原始负载。 */
  data: Dict;
  state: Dict;
}

/** 事件回调映射。 */
export interface BotEventMap extends EventMap {
  /** 任意未被内置事件覆盖的网关事件。 */
  raw_event: RawEventContext;
}

type Handler = (payload: never, extra?: unknown) => void | Promise<void>;

/**
 * QQ 机器人实例。
 *
 * ```ts
 * const bot = new Bot({ appid, secret, markdownSupport: true });
 * bot.on("message.group.at", async (msg) => { ... });
 * export const POST = createNextRouteHandler(bot);
 * ```
 */
export class Bot implements WebhookCapable {
  readonly appid: string;
  readonly client: ApiClient;
  readonly tokenManager: TokenManager;
  readonly messageApi: MessageApi;
  readonly mediaApi: MediaApi;
  readonly chunkedMediaApi: ChunkedMediaApi;
  readonly guildService: GuildService;
  readonly groupService: GroupService;
  readonly menuPanelService: MenuPanelService;
  readonly botService: BotService;
  readonly uploadCache: UploadCache;

  private readonly config: BotConfig;
  private readonly logger: Logger;
  private readonly handler: WebhookHandler;
  private readonly middlewares: Middleware[] = [];
  private readonly listeners = new Map<string, Set<Handler>>();
  private selfId: string | null = null;
  /** selfId 拉取失败的时间戳，负缓存避免每条消息都打一次 API。 */
  private selfIdFailedAt = 0;
  /** 运行时注入的后台任务续命能力（见 `setWaitUntil`）。 */
  private waitUntil?: (task: Promise<unknown>) => void;

  constructor(config: BotConfig) {
    if (!config.appid) throw new Error("Bot: 缺少 appid");
    if (!config.secret) throw new Error("Bot: 缺少 secret");

    this.config = config;
    this.appid = config.appid;
    this.logger = resolveLogger(config.logger);

    this.client = new ApiClient({
      baseUrl: config.apiBaseUrl,
      logger: this.logger,
      defaultTimeoutMs: config.timeoutMs,
    });
    this.tokenManager = new TokenManager({
      appid: config.appid,
      secret: config.secret,
      baseUrl: config.tokenBaseUrl,
      logger: this.logger,
      store: config.tokenStore,
    });

    this.uploadCache = config.uploadCache ?? new UploadCache();
    this.messageApi = new MessageApi(this.client, this.tokenManager, {
      appid: config.appid,
      markdownSupport: config.markdownSupport,
    });
    this.mediaApi = new MediaApi(this.client, this.tokenManager, {
      logger: this.logger,
      uploadCache: this.uploadCache,
    });
    this.chunkedMediaApi = new ChunkedMediaApi(this.client, this.tokenManager, {
      logger: this.logger,
      uploadCache: this.uploadCache,
    });
    this.guildService = new GuildService(this.client, this.tokenManager, this.logger);
    this.groupService = new GroupService(this.client, this.tokenManager, this.logger);
    this.menuPanelService = new MenuPanelService(this.client, this.tokenManager);
    this.botService = new BotService(this.client, this.tokenManager);

    this.handler = new WebhookHandler(
      {
        secret: config.secret,
        skipVerify: config.skipSignatureVerify,
        onValidation: () => this.logger.info("[ska-bot:bot] 回调地址校验通过"),
        timestampToleranceMs: config.timestampToleranceMs,
        replayTtlMs: config.replayTtlMs,
        replayCacheSize: config.replayCacheSize,
        rememberEvent: config.rememberEvent,
      },
      {
        logger: this.logger,
        onEvent: (packet) => this.dispatch(packet),
      },
    );
  }

  // ============ 事件订阅 ============

  /** 订阅事件。支持细分事件名与父级事件名（如 `message.group` 同时收到 `message.group.at`）。 */
  on<K extends keyof BotEventMap>(event: K, handler: BotEventMap[K]): this;
  on(event: string, handler: (...args: never[]) => void | Promise<void>): this;
  on(event: string, handler: unknown): this {
    const set = this.listeners.get(event) ?? new Set<Handler>();
    set.add(handler as Handler);
    this.listeners.set(event, set);
    return this;
  }

  /** 取消订阅。 */
  off(event: string, handler: (...args: never[]) => void | Promise<void>): this {
    this.listeners.get(event)?.delete(handler as Handler);
    return this;
  }

  /** 注册中间件。 */
  use(...middlewares: Middleware[]): this {
    for (const middleware of middlewares) {
      if (typeof middleware !== "function") {
        throw new Error("Bot.use: 中间件必须是函数");
      }
      this.middlewares.push(middleware);
    }
    return this;
  }

  /** 已注册的中间件（诊断用）。 */
  getMiddlewares(): readonly Middleware[] {
    return this.middlewares;
  }

  // ============ Webhook 接入 ============

  /**
   * 注入运行时的后台任务续命能力。
   *
   * 默认情况下 `handleWebhook` 会**等待事件处理完成后再返回 ACK**，
   * 这是 Serverless 下不会丢任务的做法（Vercel / Lambda 在响应返回后冻结函数）。
   *
   * 若业务较慢（大模型推理、多段补发消息、写日志落库），可注入 `waitUntil`
   * 改为「先 ACK、后台继续处理」，避免平台等待超时后重推事件。
   *
   * ```ts
   * // app/api/qq/webhook/route.ts
   * import { waitUntil } from "@vercel/functions";
   * import { createNextRouteHandler } from "ska-bot/next";
   *
   * export const POST = createNextRouteHandler(bot, { waitUntil });
   * // 等价于：
   * // bot.setWaitUntil(waitUntil);
   * // export const POST = createNextRouteHandler(bot);
   * ```
   *
   * `next/server` 的 `after` 同样适配：
   * ```ts
   * import { after } from "next/server";
   * bot.setWaitUntil((task) => after(() => task));
   * ```
   */
  setWaitUntil(fn: (task: Promise<unknown>) => void): this {
    this.waitUntil = fn;
    this.handler.setWaitUntil(fn);
    return this;
  }

  /** 处理一次 Webhook 请求（Next.js / Express / Koa / node 适配器统一入口）。 */
  async handleWebhook(request: WebhookRequest): Promise<WebhookResponse> {
    return this.handler.handle(request);
  }

  // ============ 事件分发 ============

  private async dispatch(packet: { t?: string; d?: unknown; id?: string }): Promise<void> {
    const eventType = packet.t ?? "";
    const payload = (packet.d ?? {}) as Dict;

    if (!eventType || Object.keys(payload).length === 0) return;

    // READY 事件：记录自身 ID 供防回声使用
    if (eventType === "READY") {
      const user = (payload.user ?? {}) as Dict;
      this.selfId = String(user.id ?? payload.bot_id ?? "") || null;
      await this.emit("system", payload);
      return;
    }

    const parsed = parseEvent(eventType, payload);

    if (!parsed) {
      await this.emitRaw(eventType, payload);
      return;
    }

    const event = parsed.event;

    if (isMessageLike(event)) {
      await this.handleMessage(event as MessageEvent, parsed.names);
      return;
    }

    if (isActionLike(event)) {
      await this.handleAction(event as ActionEvent);
    }

    // 通用事件派发（含别名）
    for (const name of parsed.names) {
      await this.emit(name, event);
    }
  }

  private async handleMessage(
    event: MessageEvent,
    names: Array<keyof EventMap>,
  ): Promise<void> {
    const ctx = createMiddlewareContext({ message: event, log: this.logger });
    ctx.state.selfId = this.selfId ?? await this.resolveSelfId();
    ctx.state.api = this.buildMessageApi(event);

    try {
      await runMiddlewareChain(this.middlewares, ctx, async () => {
        for (const name of names) {
          await this.emit(name, event, ctx, { rethrow: true });
        }
      });

      if (ctx.shortCircuitReply) {
        const api = ctx.state.api as { sendText: (text: string) => Promise<unknown> };
        await api.sendText(ctx.shortCircuitReply);
      }
    } catch (error) {
      this.logger.error?.(`[ska-bot:bot] 消息处理失败: ${formatErrorMessage(error)}`);
      throw toError(error);
    }
  }

  private async handleAction(event: ActionEvent): Promise<void> {
    const ctx: InteractionContext = {
      bot: this,
      event,
      state: {},
      reply: async (code = 0) => {
        await this.messageApi.acknowledgeInteraction(event.interaction_id, code);
      },
    };
    await this.emit("interaction", ctx);
  }

  /** 构造面向单条消息的便捷 API（写入 ctx.state.api）。 */
  private buildMessageApi(event: MessageEvent): {
    sendText: (content: string, source?: Quotable) => Promise<MessageResponse>;
    send: (message: Sendable, source?: Quotable) => Promise<MessageResponse>;
    reply: (message?: Sendable) => Promise<MessageResponse>;
    recall: (messageId: string) => Promise<void>;
    sendTyping: (durationSec?: number) => Promise<unknown>;
    sendMedia: (message: Sendable) => Promise<MessageResponse>;
  } {
    const scope = resolveScope(event)!;
    const targetId = resolveTargetId(event)!;

    const send = (message: Sendable, source?: Quotable) =>
      this.sendMessage({ scope, targetId, message, source: source ?? undefined });

    return {
      send,
      sendText: (content: string, source?: Quotable) => send(segment.text(content), source),
      reply: (message: Sendable = segment.text("")) => send(message),
      recall: (messageId: string) => this.recallMessage(scope, targetId, messageId),
      sendTyping: (durationSec = 30) => this.sendTyping(event.sender.user_id, { msgId: event.id, durationSec }),
      sendMedia: (message: Sendable) => send(message),
    };
  }

  private async emitRaw(eventType: string, data: Dict): Promise<void> {
    const ctx: RawEventContext = { bot: this, eventType, data, state: {} };
    await this.emit("raw_event", ctx);
  }

  private async emit(
    event: string,
    payload: unknown,
    extra?: unknown,
    options: { rethrow?: boolean } = {},
  ): Promise<void> {
    // 逐级派发：message.group.at → message.group → message
    const parts = event.split(".");
    const names: string[] = [];
    for (let i = parts.length; i > 0; i--) {
      names.push(parts.slice(0, i).join("."));
    }

    for (const name of names) {
      const handlers = this.listeners.get(name);
      if (!handlers) continue;
      for (const handler of handlers) {
        try {
          await (handler as (a: unknown, b?: unknown) => unknown)(payload, extra);
        } catch (error) {
          if (options.rethrow) throw error;
          this.logger.error?.(
            `[ska-bot:bot] 事件 "${name}" 处理异常: ${formatErrorMessage(error)}`,
          );
        }
      }
    }
  }

  // ============ 实体 ============

  /** 群聊实体。 */
  group(id: string): Group {
    return new Group(this.entityContext(), id);
  }

  /** 单聊用户实体。 */
  user(id: string): User {
    return new User(this.entityContext(), id);
  }

  /** 子频道实体。 */
  channel(id: string): Channel {
    return new Channel(this.entityContext(), id);
  }

  /** 频道实体。 */
  guild(id: string): Guild {
    return new Guild(this.entityContext(), id);
  }

  /** 频道私信实体。 */
  direct(guildId: string): Direct {
    return new Direct(this.entityContext(), guildId);
  }

  private entityContext(): EntityContext {
    return {
      sendMessage: (options) => this.sendMessage(options),
      uploadMedia: (options) => this.upload(options),
      recallMessage: (scope, targetId, messageId) => this.recallMessage(scope, targetId, messageId),
      groupService: this.groupService,
      guildService: this.guildService,
      menuPanelService: this.menuPanelService,
      botService: this.botService,
      sendStream: (openid, chunks, options) => this.sendStream(openid, chunks, options),
    };
  }

  // ============ 消息发送 ============

  /**
   * 统一发送入口。
   *
   * 自动完成：消息段构建 → 媒体上传 → 请求体组装 → 发送。
   */
  async sendMessage(options: {
    scope: "c2c" | "group" | "channel" | "dm";
    targetId: string;
    message: Sendable;
    source?: Quotable;
    /** 主动消息标记（单聊续期）。 */
    isWakeup?: boolean;
    extra?: Dict;
  }): Promise<MessageResponse> {
    const { scope, targetId, message, source } = options;

    const builder = new MessageBuilder({
      appid: this.appid,
      isChannel: scope === "channel" || scope === "dm",
      source: source ? { id: source.id, event_id: source.event_id } : undefined,
      markdownSupport: this.config.markdownSupport,
    });

    const result = await builder.build(message);

    // 富媒体需要先上传（仅群聊 / 单聊支持）
    if (result.isFile && result.filePayload.file !== undefined) {
      if (scope !== "c2c" && scope !== "group") {
        throw new Error(`会话场景 ${scope} 不支持富媒体上传`);
      }
      const upload = await this.upload({
        scope,
        targetId,
        fileType: (result.filePayload.file_type ?? 1) as MediaFileType,
        file: result.filePayload.file,
        fileName: result.filePayload.file_name,
      });
      result.messagePayload.media = { file_info: upload.file_info };
      result.messagePayload.msg_type = 7;
    } else if (result.isFile && result.filePayload.url) {
      if (scope !== "c2c" && scope !== "group") {
        throw new Error(`会话场景 ${scope} 不支持富媒体上传`);
      }
      const upload = await this.upload({
        scope,
        targetId,
        fileType: (result.filePayload.file_type ?? 1) as MediaFileType,
        file: result.filePayload.url,
        fileName: result.filePayload.file_name,
      });
      result.messagePayload.media = { file_info: upload.file_info };
      result.messagePayload.msg_type = 7;
    }

    const body: Dict = { ...result.messagePayload };
    if (options.isWakeup) body.is_wakeup = true;
    if (options.extra) Object.assign(body, options.extra);

    return this.messageApi.sendRaw(scope, targetId, body as Record<string, unknown>);
  }

  /** 发送纯文本（自动处理 markdown 权限）。 */
  async sendText(
    scope: "c2c" | "group",
    targetId: string,
    content: string,
    options: { msgId?: string; eventId?: string } = {},
  ): Promise<MessageResponse> {
    return this.messageApi.send(scope, targetId, content, options);
  }

  /** 撤回消息。 */
  async recallMessage(
    scope: "c2c" | "group" | "channel" | "dm",
    targetId: string,
    messageId: string,
  ): Promise<void> {
    return this.messageApi.recall(scope, targetId, messageId);
  }

  /** 发送「正在输入」状态（仅单聊）。 */
  async sendTyping(
    openid: string,
    options: { msgId?: string; durationSec?: number } = {},
  ): Promise<{ refIdx?: string }> {
    return this.messageApi.sendInputNotify(openid, {
      msgId: options.msgId,
      inputSecond: options.durationSec ?? 30,
    });
  }

  /** 上传媒体（自动在小文件 / 分块上传之间路由）。 */
  async upload(options: {
    scope: "c2c" | "group";
    targetId: string;
    fileType: MediaFileType;
    file: string | Buffer;
    fileName?: string;
    onProgress?: (uploaded: number, total: number) => void;
  }): Promise<UploadMediaResponse> {
    const { scope, targetId, fileType, file, fileName } = options;

    // http(s) 链接交给平台转存，无需分块
    if (typeof file === "string" && /^https?:\/\//i.test(file)) {
      return this.mediaApi.upload(fileType, {
        url: file,
        targetId,
        targetType: scope,
        fileName,
      });
    }

    let buffer: Buffer;
    if (typeof file === "string") {
      if (file.startsWith("base64://") || /^data:[^;,]+;base64,/.test(file)) {
        const { decodeBase64Source } = await import("./utils/file.js");
        buffer = decodeBase64Source(file);
      } else {
        const fs = await import("node:fs");
        buffer = await fs.promises.readFile(file);
      }
    } else {
      buffer = file;
    }

    if (buffer.length >= LARGE_FILE_THRESHOLD) {
      return this.chunkedMediaApi.upload({
        scope,
        targetId,
        fileType,
        source: { kind: "buffer", buffer },
        fileName,
        onProgress: options.onProgress
          ? (progress) => options.onProgress!(progress.uploadedBytes, progress.totalBytes)
          : undefined,
      });
    }

    return this.mediaApi.upload(fileType, {
      buffer,
      targetId,
      targetType: scope,
      fileName,
      onProgress: options.onProgress,
    });
  }

  // ============ 流式消息 ============

  /**
   * 创建单聊流式会话（逐段输出，适合大模型流式回答）。
   *
   * ```ts
   * const stream = bot.stream({ openid, msgId });
   * for await (const chunk of llm) await stream.update(fullText);
   * await stream.complete();
   * ```
   */
  stream(options: { openid: string; msgId: string; eventId?: string; throttleMs?: number }): StreamSession {
    return new StreamSession(this.messageApi, {
      openid: options.openid,
      msgId: options.msgId,
      eventId: options.eventId,
      throttleMs: options.throttleMs,
      logger: this.logger,
    });
  }

  /** 把文本流一次性写成单聊流式消息。 */
  async sendStream(
    openid: string,
    chunks: AsyncIterable<string> | Iterable<string>,
    options: { msgId?: string; eventId?: string } = {},
  ): Promise<MessageResponse | undefined> {
    const session = new StreamSession(this.messageApi, {
      openid,
      msgId: options.msgId ?? "",
      eventId: options.eventId,
      logger: this.logger,
    });

    let latest = "";
    for await (const chunk of chunks) {
      latest += chunk;
      await session.update(latest);
    }
    return session.complete();
  }

  /** 应答互动事件。 */
  async acknowledgeInteraction(interactionId: string, code = 0): Promise<void> {
    return this.messageApi.acknowledgeInteraction(interactionId, code);
  }

  // ============ 工具 ============

  /** 当前订阅的 intent 掩码。 */
  get intents(): number {
    return resolveIntents(this.config.intents) | Intents.GROUP_AND_C2C_EVENT;
  }

  /** 获取机器人自身信息（同时刷新 selfId）。 */
  async getSelfInfo(): Promise<Dict> {
    const info = await this.botService.getSelfInfo();
    this.selfId = info.id ?? this.selfId;
    return info as Dict;
  }

  /**
   * 解析机器人自身 ID。
   *
   * 群聊 / 单聊场景无法从消息本身推断机器人 ID，因此在首次需要时拉取一次
   * `GET /users/@me` 并缓存。缓存按需失效，不依赖定时器。
   */
  private async resolveSelfId(): Promise<string | undefined> {
    if (this.selfId) return this.selfId;
    if (Date.now() - this.selfIdFailedAt < SELF_ID_RETRY_MS) return undefined;
    try {
      const info = await this.botService.getSelfInfo();
      if (info.id) {
        this.selfId = info.id;
        this.selfIdFailedAt = 0;
        return info.id;
      }
      this.selfIdFailedAt = Date.now();
    } catch (error) {
      this.selfIdFailedAt = Date.now();
      this.logger.debug?.(`[ska-bot:bot] 获取自身信息失败: ${formatErrorMessage(error)}`);
    }
    return undefined;
  }

  /** 强制刷新 access_token。 */
  async refreshToken(): Promise<string> {
    return this.tokenManager.refresh();
  }
}

// ============ 辅助函数 ============

function resolveScope(event: MessageEvent): "c2c" | "group" | "channel" | "dm" | null {
  switch (event.message_type) {
    case "private":
      return "c2c";
    case "group":
      return "group";
    case "guild":
      return "channel";
    case "direct":
      return "dm";
    default:
      return null;
  }
}

function resolveTargetId(event: MessageEvent): string | null {
  switch (event.message_type) {
    case "private":
      return event.sender.user_id || null;
    case "group":
      return event.group_id || null;
    case "guild":
      return event.channel_id || null;
    case "direct":
      return event.guild_id || null;
    default:
      return null;
  }
}

function isMessageLike(event: unknown): boolean {
  if (typeof event !== "object" || event === null) return false;
  const type = (event as MessageEvent).message_type;
  return type === "guild" || type === "direct" || type === "group" || type === "private";
}

function isActionLike(event: unknown): boolean {
  return typeof event === "object" && event !== null && (event as ActionEvent).message_type === "action";
}

/** selfId 拉取失败后的重试间隔。 */
const SELF_ID_RETRY_MS = 10 * 60_000;
