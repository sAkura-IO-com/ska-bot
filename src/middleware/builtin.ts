/**
 * 内置中间件集合。
 *
 * 覆盖 QQ 机器人常见需求：错误兜底、消息去重、内容清洗、限流、
 * 并发串行、访问控制、@ 门控、引用解析、历史缓冲、提示语格式化、
 * 输入状态提示、斜杠指令。
 *
 * 注意：内置中间件在 Serverless 下使用的是**实例级内存**状态；
 * 多实例部署时若需要跨实例共享，请自行实现并注入外部存储。
 *
 * 推荐的注册顺序（涉及文本改写的中间件要排在门控之后）：
 * ```ts
 * bot.use(errorHandler());                                   // 最先：兜住所有下游异常
 * bot.use(messageFilter({ skipSelfEcho: true }));            // 过滤自回声 / 重复 / 空消息
 * bot.use(rateLimiter());                                    // 限流
 * bot.use(accessPolicy({ allow: [...] }));                   // 访问控制
 * bot.use(mentionGate({ requireMentionInGroup: true }));     // @ 门控（需在清洗之前）
 * bot.use(contentSanitizer({ stripBotMention: true }));      // 清洗：会移除 @机器人 段
 * bot.use(quoteRef());
 * bot.use(historyBuffer());
 * bot.use(envelopeFormatter());
 * bot.use(typingIndicator());
 * bot.use(slashCommand());
 * ```
 */

import type { Middleware, MiddlewareContext } from "./types.js";
import type { MessageElem } from "../message/elements.js";
import type { Dict } from "../utils/object.js";
import type { KVStore } from "../storage/kv-store.js";
import { formatErrorMessage } from "../utils/format.js";
import { collapseWhitespace } from "../utils/object.js";
import { extractPlainText } from "../message/parser.js";

// ============ 错误处理 ============

export interface ErrorHandlerOptions {
  /** 出错时的兜底回复，默认 `服务开小差了，请稍后再试~`。设为 false 关闭回复。 */
  reply?: string | false;
  /** 自定义错误处理。 */
  onError?: (error: unknown, ctx: MiddlewareContext) => void | Promise<void>;
}

/**
 * 捕获下游异常并给出友好回复。
 *
 * 建议放在中间件链最外层（第一个 `use`）。
 */
export function errorHandler(options: ErrorHandlerOptions = {}): Middleware {
  const replyText = options.reply === false ? null : (options.reply ?? "服务开小差了，请稍后再试~");

  return async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      ctx.log.error(`[errorHandler] 处理消息失败: ${formatErrorMessage(error)}`);
      await options.onError?.(error, ctx);

      if (replyText && ctx.message) {
        try {
          const api = ctx.state.api as { sendText?: (content: string) => Promise<unknown> } | undefined;
          if (api?.sendText) await api.sendText(replyText);
        } catch (replyError) {
          ctx.log.error(`[errorHandler] 兜底回复失败: ${formatErrorMessage(replyError)}`);
        }
      }
    }
  };
}

// ============ 消息过滤 / 去重 ============

export interface MessageFilterOptions {
  /** 跳过机器人自己发的消息（防回声），默认 true。 */
  skipSelfEcho?: boolean;
  /**
   * 跳过机器人作者的消息（含其它机器人），默认 false。
   *
   * 群 / 单聊场景 selfId 与 openid 不同源，`skipSelfEcho` 不可靠，自回声请用这个。
   */
  skipBotAuthor?: boolean;
  /** 去重窗口（毫秒）。设为 0 关闭。默认 5000。 */
  dedupWindowMs?: number;
  /** 过滤空消息（无文本且无附件），默认 true。 */
  skipEmpty?: boolean;
  /**
   * 外部存储：注入后去重窗口跨实例共享，多副本部署下依然有效。
   *
   * 不注入时使用实例内存，仅单实例内有效（Serverless 多副本下为近似去重）。
   */
  store?: KVStore;
  /** 外部存储的键前缀，避免与其他数据冲突。 */
  keyPrefix?: string;
  /** 额外过滤条件。 */
  filter?: (ctx: MiddlewareContext) => boolean;
}

/** 消息过滤：自回声、重复消息、空消息。 */
export function messageFilter(options: MessageFilterOptions = {}): Middleware {
  const skipSelfEcho = options.skipSelfEcho !== false;
  const skipBotAuthor = options.skipBotAuthor === true;
  const windowMs = options.dedupWindowMs ?? 5000;
  const skipEmpty = options.skipEmpty !== false;
  const store = options.store;
  const prefix = options.keyPrefix ?? "ska-bot:dedup:";
  const seen = new Map<string, number>();

  /** 内存去重（同步，兜底路径）。 */
  const checkMemory = (id: string): boolean => {
    const now = Date.now();
    for (const [key, timestamp] of seen) {
      if (now - timestamp > windowMs) seen.delete(key);
    }
    const previous = seen.get(id);
    if (previous !== undefined && now - previous <= windowMs) return false;
    seen.set(id, now);
    return true;
  };

  return async (ctx, next) => {
    const message = ctx.message;

    if (skipSelfEcho && message.sender.user_id === ctx.state.selfId) {
      ctx.stop("self-echo");
      return;
    }

    if (skipBotAuthor && message.sender.bot === true) {
      ctx.stop("bot-author");
      return;
    }

    if (skipEmpty) {
      const hasText = message.plain_text.trim().length > 0;
      const hasAttachment = (message.attachments?.length ?? 0) > 0 || hasRichElement(message.message);
      if (!hasText && !hasAttachment) {
        ctx.stop("empty-message");
        return;
      }
    }

    if (windowMs > 0 && message.id) {
      if (store) {
        // 外部存储：多实例共享去重窗口
        const key = `${prefix}${message.id}`;
        try {
          const existing = await store.get(key);
          if (existing !== null) {
            ctx.stop("duplicate-message");
            return;
          }
          await store.set(key, "1", Math.ceil(windowMs / 1000));
        } catch (error) {
          // 存储故障不应阻断消息处理，降级到内存去重
          ctx.log.warn?.(
            `[messageFilter] 外部去重存储异常，降级为内存去重: ${formatErrorMessage(error)}`,
          );
          if (!checkMemory(message.id)) {
            ctx.stop("duplicate-message");
            return;
          }
        }
      } else if (!checkMemory(message.id)) {
        ctx.stop("duplicate-message");
        return;
      }
    }

    if (options.filter && !options.filter(ctx)) {
      ctx.stop("filtered");
      return;
    }

    await next();
  };
}

function hasRichElement(elements: MessageElem[]): boolean {
  return elements.some((elem) => elem.type !== "text" && elem.type !== "reply");
}

// ============ 内容清洗 ============

export interface ContentSanitizerOptions {
  /** 移除消息中对机器人的 @，默认 true。 */
  stripBotMention?: boolean;
  /** 折叠连续空白，默认 true。 */
  collapseWhitespace?: boolean;
  /** 移除末尾空白，默认 true。 */
  trim?: boolean;
  /** 机器人自身 ID 列表（用于匹配 @）。 */
  selfIds?: string[];
}

/** 清洗消息文本：去掉 @机器人、表情占位、多余空白。 */
export function contentSanitizer(options: ContentSanitizerOptions = {}): Middleware {
  const stripBotMention = options.stripBotMention !== false;
  const collapse = options.collapseWhitespace !== false;
  const trim = options.trim !== false;

  return async (ctx, next) => {
    const message = ctx.message;

    // 先按消息段剔除「@机器人」，再据此重算纯文本，避免正则错配昵称
    if (stripBotMention) {
      const ids = new Set<string>([
        ...(options.selfIds ?? []),
        String(ctx.state.selfId ?? ""),
      ].filter(Boolean));

      const filtered = message.message.filter(
        (elem) => !(elem.type === "at" && ids.has(String((elem.data as { user_id: string }).user_id))),
      );

      message.message = filtered;
      message.plain_text = extractPlainText(filtered);
    }

    let text = message.plain_text ?? "";
    if (collapse) text = collapseWhitespace(text);
    if (trim) text = text.trim();

    message.plain_text = text;
    ctx.state.text = text;

    await next();
  };
}

// ============ 限流 ============

export interface RateLimiterOptions {
  /** 单用户窗口内最大消息数。 */
  perUser?: { limit: number; windowMs: number };
  /** 单会话（群 / 频道）窗口内最大消息数。 */
  perScope?: { limit: number; windowMs: number };
  /** 全局窗口内最大消息数。 */
  global?: { limit: number; windowMs: number };
  /** 超限时的提示，默认不提示。 */
  notice?: string;
  /**
   * 只对满足条件的消息计数与限流，返回 false 的消息直接放行。
   * 用于「只入库不回复」的流量绕开限流，避免回复额度被群闲聊挤占。
   */
  appliesTo?: (ctx: MiddlewareContext) => boolean;
  /**
   * 外部存储：注入后限流计数跨实例共享，多副本部署下依然有效。
   *
   * 不注入时使用实例内存，仅单实例内有效（Serverless 多副本下为近似限流）。
   * 注意：外部存储路径使用「固定窗口」计数（内存路径为滑动窗口），
   * 精度略低但足以防止滥用。
   */
  store?: KVStore;
  /** 外部存储的键前缀。 */
  keyPrefix?: string;
}

/** 三级限流（用户 / 会话 / 全局）。 */
export function rateLimiter(options: RateLimiterOptions = {}): Middleware {
  const perUser = options.perUser ?? { limit: 5, windowMs: 5000 };
  const perScope = options.perScope ?? { limit: 30, windowMs: 10_000 };
  const global = options.global ?? { limit: 200, windowMs: 10_000 };
  const store = options.store;
  const prefix = options.keyPrefix ?? "ska-bot:ratelimit:";

  const userHits = new Map<string, number[]>();
  const scopeHits = new Map<string, number[]>();
  const globalHits: number[] = [];

  const check = (map: Map<string, number[]>, key: string, config: { limit: number; windowMs: number }): boolean => {
    const now = Date.now();
    const hits = (map.get(key) ?? []).filter((time) => now - time < config.windowMs);
    if (hits.length >= config.limit) {
      map.set(key, hits);
      return false;
    }
    hits.push(now);
    map.set(key, hits);
    return true;
  };

  /** 外部存储的固定窗口计数；返回 false 表示超限。 */
  const checkStore = async (
    key: string,
    config: { limit: number; windowMs: number },
  ): Promise<boolean> => {
    const bucketKey = `${prefix}${key}:${Math.floor(Date.now() / config.windowMs)}`;
    const current = Number((await store!.get(bucketKey)) ?? "0") || 0;
    if (current >= config.limit) return false;
    await store!.set(bucketKey, String(current + 1), Math.ceil(config.windowMs / 1000) + 1);
    return true;
  };

  return async (ctx, next) => {
    if (options.appliesTo && !options.appliesTo(ctx)) {
      await next();
      return;
    }

    const userKey = ctx.message.sender.user_id;
    const scopeKey = ctx.message.group_id ?? ctx.message.channel_id ?? ctx.message.user_openid ?? "unknown";

    if (store) {
      try {
        const allowed =
          (await checkStore(`u:${userKey}`, perUser)) &&
          (await checkStore(`s:${scopeKey}`, perScope)) &&
          (await checkStore("g:all", global));
        if (!allowed) {
          ctx.log.debug?.("[rateLimiter] 触发限流（外部存储）");
          if (options.notice) ctx.shortCircuitReply = options.notice;
          ctx.stop("rate-limited");
          return;
        }
        await next();
        return;
      } catch (error) {
        ctx.log.warn?.(
          `[rateLimiter] 外部存储异常，降级为内存限流: ${formatErrorMessage(error)}`,
        );
      }
    }

    const now = Date.now();
    while (globalHits.length > 0 && now - globalHits[0] > global.windowMs) globalHits.shift();

    if (
      !check(userHits, userKey, perUser) ||
      !check(scopeHits, scopeKey, perScope) ||
      globalHits.length >= global.limit
    ) {
      ctx.log.debug?.("[rateLimiter] 触发限流");
      if (options.notice) ctx.shortCircuitReply = options.notice;
      ctx.stop("rate-limited");
      return;
    }

    globalHits.push(now);
    await next();
  };
}

// ============ 并发串行 ============

export interface ConcurrencyGuardOptions {
  /** 按什么维度串行，默认按会话。 */
  keyOf?: (ctx: MiddlewareContext) => string;
  /** 同一会话已有任务在跑时的策略：`queue` 排队、`drop` 丢弃。默认 `queue`。 */
  strategy?: "queue" | "drop";
}

/** 保证同一会话内的消息被**串行**处理，避免状态竞争与响应乱序。 */
export function concurrencyGuard(options: ConcurrencyGuardOptions = {}): Middleware {
  const strategy = options.strategy ?? "queue";
  const keyOf = options.keyOf ?? ((ctx: MiddlewareContext) =>
    ctx.message.group_id ?? ctx.message.channel_id ?? ctx.message.sender.user_id);

  const running = new Map<string, Promise<void>>();

  return async (ctx, next) => {
    const key = keyOf(ctx);
    const previous = running.get(key);

    if (previous) {
      if (strategy === "drop") {
        ctx.stop("busy");
        return;
      }
      await previous.catch(() => undefined);
    }

    let resolveCurrent: () => void = () => {};
    const current = new Promise<void>((resolve) => {
      resolveCurrent = resolve;
    });
    running.set(key, current);

    try {
      await next();
    } finally {
      resolveCurrent();
      if (running.get(key) === current) running.delete(key);
    }
  };
}

// ============ 访问控制 ============

export interface AccessPolicyOptions {
  /** 允许的群 / 单聊 / 频道白名单；为空表示不限制。 */
  allow?: string[];
  /** 拒绝名单，优先级高于 allow。 */
  deny?: string[];
  /** 匹配维度，默认按会话 ID（群/频道），可改为按用户。 */
  by?: "scope" | "user";
  /** 被拒绝时的提示。 */
  notice?: string;
}

/** 基于白 / 黑名单的访问控制。 */
export function accessPolicy(options: AccessPolicyOptions = {}): Middleware {
  const allow = new Set(options.allow ?? []);
  const deny = new Set(options.deny ?? []);
  const by = options.by ?? "scope";

  return async (ctx, next) => {
    const key = by === "user"
      ? ctx.message.sender.user_id
      : (ctx.message.group_id ?? ctx.message.channel_id ?? ctx.message.user_openid ?? "");

    if (deny.has(key)) {
      ctx.stop("denied");
      return;
    }
    if (allow.size > 0 && !allow.has(key)) {
      ctx.stop("not-allowed");
      return;
    }

    await next();
  };
}

// ============ @ 门控 ============

export interface MentionGateOptions {
  /** 群聊中必须 @ 机器人才响应，默认 true。 */
  requireMentionInGroup?: boolean;
  /** 单聊始终响应，默认 true。 */
  alwaysAnswerC2C?: boolean;
  /** 频道中必须 @，默认 true。 */
  requireMentionInChannel?: boolean;
  /** 当消息中还 @ 了其他人时是否忽略，默认 false。 */
  ignoreOtherMentions?: boolean;
}

/** 群聊 / 频道中的 @ 门控。 */
export function mentionGate(options: MentionGateOptions = {}): Middleware {
  const requireGroup = options.requireMentionInGroup !== false;
  const alwaysC2C = options.alwaysAnswerC2C !== false;
  const requireChannel = options.requireMentionInChannel !== false;

  return async (ctx, next) => {
    const message = ctx.message;
    const selfIds = new Set<string>([
      String(ctx.state.selfId ?? ""),
      ...((ctx.state.selfIds as string[] | undefined) ?? []),
    ]);

    const ats = message.message
      .filter((elem) => elem.type === "at")
      .map((elem) => String((elem.data as { user_id: string }).user_id));

    // 艾特模式的 content 已被平台剥掉 @（解析结果里没有 at 段），全量模式靠 is_you 标记
    const mentionedMe =
      message.mentioned_me === true ||
      message.sub_type === "at" ||
      ats.some((id) => selfIds.has(id));

    if (message.message_type === "private") {
      if (alwaysC2C) {
        await next();
      } else {
        ctx.stop("c2c-disabled");
      }
      return;
    }

    if (message.message_type === "direct" && !requireChannel) {
      await next();
      return;
    }

    if (message.message_type === "group" && !requireGroup) {
      await next();
      return;
    }

    if (message.message_type === "guild" && !requireChannel) {
      await next();
      return;
    }

    if (options.ignoreOtherMentions) {
      const others = ats.filter((id) => !selfIds.has(id) && id !== "all");
      if (others.length > 0) {
        ctx.stop("other-mentions");
        return;
      }
    }

    if (!mentionedMe && !ats.includes("all")) {
      ctx.state.mentionMissed = true;
      ctx.stop("no-mention");
      return;
    }

    ctx.state.mentioned = true;
    await next();
  };
}

// ============ 引用解析 ============

export interface QuoteRefOptions {
  /** 引用内容在 prompt 中的最大长度。 */
  maxQuoteLength?: number;
}

/** 解析消息中的引用片段，写入 `ctx.state.quote`。 */
export function quoteRef(options: QuoteRefOptions = {}): Middleware {
  const maxLength = options.maxQuoteLength ?? 500;

  return async (ctx, next) => {
    const message = ctx.message;
    const replyElem = message.message.find((elem) => elem.type === "reply");
    if (replyElem) {
      const quote = (replyElem.data as { id?: string }).id;
      if (quote) {
        ctx.state.quote = {
          id: quote,
          text: message.plain_text.slice(0, maxLength),
        };
      }
    }
    await next();
  };
}

// ============ 历史缓冲 ============

export interface HistoryBufferOptions {
  /** 每个会话保留的消息条数，默认 20。 */
  limit?: number;
  /** 仅统计群 / 频道消息，默认 true。 */
  groupOnly?: boolean;
}

/** 在内存中保留每个会话的最近消息，供上下文拼接。 */
export function historyBuffer(options: HistoryBufferOptions = {}): Middleware {
  const limit = options.limit ?? 20;
  const groupOnly = options.groupOnly !== false;
  const buffers = new Map<string, Array<{ sender: string; text: string; at: number }>>();

  return async (ctx, next) => {
    const message = ctx.message;
    if (!groupOnly || message.message_type === "group" || message.message_type === "guild") {
      const key = message.group_id ?? message.channel_id ?? "global";
      const buffer = buffers.get(key) ?? [];
      buffer.push({
        sender: message.sender.user_name || message.sender.user_id,
        text: message.plain_text,
        at: Number(message.timestamp) || Date.now(),
      });
      while (buffer.length > limit) buffer.shift();
      buffers.set(key, buffer);
      ctx.state.history = [...buffer];
    }
    await next();
  };
}

// ============ 提示语格式化 ============

export interface EnvelopeFormatterOptions {
  /** 是否附加发送者信息，默认 true。 */
  includeSender?: boolean;
  /** 是否附加会话标识，默认 false。 */
  includeScope?: boolean;
  /** 是否附加时间，默认 false。 */
  includeTimestamp?: boolean;
  /** 输出模板。可用 `{sender}` `{text}` `{scope}` `{time}` 占位。 */
  template?: string;
}

/** 把消息组装为便于交给大模型的文本（含上下文元信息）。 */
export function envelopeFormatter(options: EnvelopeFormatterOptions = {}): Middleware {
  const includeSender = options.includeSender !== false;
  const includeScope = options.includeScope === true;
  const includeTimestamp = options.includeTimestamp === true;

  return async (ctx, next) => {
    const message = ctx.message;
    const parts: string[] = [];

    if (includeSender) parts.push(`[发送者: ${message.sender.user_name || message.sender.user_id}]`);
    if (includeScope) parts.push(`[会话: ${message.group_id ?? message.channel_id ?? "私聊"}]`);
    if (includeTimestamp) parts.push(`[时间: ${new Date(Number(message.timestamp) || Date.now()).toISOString()}]`);

    const context = parts.join(" ");
    const text = message.plain_text;
    const template = options.template;
    const envelope = template
      ? template
          .replace("{sender}", message.sender.user_name || message.sender.user_id)
          .replace("{text}", text)
          .replace("{scope}", message.group_id ?? message.channel_id ?? "private")
          .replace("{time}", String(message.timestamp))
      : context
        ? `${context} ${text}`
        : text;

    ctx.state.envelope = envelope;
    ctx.state.prompt = envelope;

    await next();
  };
}

// ============ 输入状态提示 ============

export interface TypingIndicatorOptions {
  /** 仅单聊生效，默认 true。 */
  c2cOnly?: boolean;
  /** 提示时长（秒），默认 30。 */
  durationSec?: number;
}

/** 收到消息后自动向用户发送「正在输入」状态。 */
export function typingIndicator(options: TypingIndicatorOptions = {}): Middleware {
  const c2cOnly = options.c2cOnly !== false;
  const duration = options.durationSec ?? 30;

  return async (ctx, next) => {
    const sendTyping = ctx.state.sendTyping as
      | ((durationSec: number) => Promise<unknown>)
      | undefined;

    if (sendTyping && (!c2cOnly || ctx.message.message_type === "private")) {
      try {
        await sendTyping(duration);
      } catch (error) {
        ctx.log.debug?.(`[typingIndicator] 发送输入状态失败: ${formatErrorMessage(error)}`);
      }
    }

    await next();
  };
}

// ============ 斜杠指令 ============

export interface ParsedCommand {
  /** 指令名（不含前缀）。 */
  name: string;
  /** 参数数组。 */
  args: string[];
  /** 原始文本。 */
  raw: string;
}

export interface SlashCommandOptions {
  /** 指令前缀，默认 `/`。 */
  prefix?: string | string[];
  /** 是否大小写敏感，默认 false。 */
  caseSensitive?: boolean;
  /** 无匹配指令时是否继续向下游传递，默认 true。 */
  passthrough?: boolean;
}

/** 解析 `/cmd arg1 arg2` 形式的指令并写入 `ctx.state.command`。 */
export function slashCommand(options: SlashCommandOptions = {}): Middleware {
  const prefixes = Array.isArray(options.prefix)
    ? options.prefix
    : [options.prefix ?? "/"];
  const caseSensitive = options.caseSensitive === true;
  const passthrough = options.passthrough !== false;

  return async (ctx, next) => {
    const text = ctx.message.plain_text.trim();
    const prefix = prefixes.find((p) => text.startsWith(p));

    if (!prefix) {
      if (passthrough) await next();
      else ctx.stop("not-a-command");
      return;
    }

    const body = text.slice(prefix.length).trim();
    const [rawName, ...args] = body.split(/\s+/);
    const name = rawName ?? "";
    const normalized = caseSensitive ? name : name.toLowerCase();

    const command: ParsedCommand = {
      name: normalized,
      args: args.filter(Boolean),
      raw: text,
    };

    ctx.state.command = command;
    (ctx.state as Dict).commandHandled = false;

    if (passthrough) {
      await next();
    } else {
      ctx.stop("command");
    }
  };
}
