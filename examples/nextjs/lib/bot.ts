/**
 * Next.js 接入示例。
 *
 * 目录结构（复制到你的 Next.js 项目）：
 *   lib/bot.ts                      ← 本文件
 *   app/api/qq/webhook/route.ts     ← 见同目录 route.ts
 *
 * 环境变量（.env.local）：
 *   QQ_BOT_APPID=你的AppID
 *   QQ_BOT_SECRET=你的AppSecret
 */

import { Bot, segment, errorHandler, messageFilter, contentSanitizer, mentionGate } from "ska-bot";

export const bot = new Bot({
  appid: process.env.QQ_BOT_APPID ?? "",
  secret: process.env.QQ_BOT_SECRET ?? "",
  // 机器人具备 markdown 权限时开启
  markdownSupport: process.env.QQ_BOT_MARKDOWN === "1",
  logger: process.env.QQ_BOT_DEBUG === "1" ? "debug" : "info",

  // 多副本部署时注入外部 token 缓存（可选），避免每次冷启动都换取 token：
  //
  // tokenStore: {
  //   async get(key) { return (await redis.get<string>(key)) ?? null; },
  //   async set(key, value, ttl) { await redis.set(key, value, { ex: ttl }); },
  // },
});

// 多副本部署时注入外部 KV（可选），让去重 / 限流跨实例生效：
//
// const store: KVStore = { get, set, delete };
// bot.use(messageFilter({ store, skipSelfEcho: true, dedupWindowMs: 5000 }));
// bot.use(rateLimiter({ store, perUser: { limit: 5, windowMs: 5000 } }));

// ── 中间件（顺序即执行顺序）──
// 注意：mentionGate 必须早于 contentSanitizer，
// 否则 @机器人 段会先被清洗掉，导致门控无法判断是否被 @。
bot.use(errorHandler({ reply: "服务开小差了，请稍后再试~" }));
bot.use(messageFilter({ skipSelfEcho: true, dedupWindowMs: 5000 }));
bot.use(mentionGate({ requireMentionInGroup: true, alwaysAnswerC2C: true }));
bot.use(contentSanitizer({ stripBotMention: true }));

// ── 单聊 ──
bot.on("message.private.friend", async (msg) => {
  await bot.user(msg.sender.user_id).send([
    segment.reply(msg.id),
    segment.text(`echo: ${msg.plain_text}`),
  ]);
});

// ── 群聊 @ ──
bot.on("message.group.at", async (msg) => {
  await bot.group(msg.group_id!).send([
    segment.reply(msg.id),
    segment.at(msg.sender.user_id),
    segment.text(` 收到：${msg.plain_text}`),
  ]);
});

// ── 频道 ──
bot.on("message.guild", async (msg) => {
  await bot.channel(msg.channel_id!).send([segment.text(`echo: ${msg.plain_text}`)]);
});

// ── 按钮互动 ──
bot.on("interaction", async (ctx) => {
  // 必须先应答，否则客户端会一直等待
  await ctx.reply(0);

  const { scene, button_id, operator_id } = ctx.event;
  if (scene === "group" && ctx.event.group_openid) {
    await bot.group(ctx.event.group_openid).send([
      segment.text(`按钮 ${button_id} 被 ${operator_id} 点击`),
    ]);
  }
});

// ── 群成员变动通知 ──
bot.on("notice.group.member.increase", async (event) => {
  await bot.group(event.group_openid).send([segment.text("欢迎新成员！")]);
});

// ── 图片消息（自动上传）──
bot.on("message.private.friend", async (msg) => {
  const image = msg.message.find((elem) => elem.type === "image");
  if (!image) return;

  const url = (image.data as { url?: string }).url;
  if (url) {
    await bot.user(msg.sender.user_id).send([segment.image(url)]);
  }
});

// ── 流式输出示例（单聊）──
export async function streamDemo(openid: string, msgId: string, chunks: AsyncIterable<string>) {
  const stream = bot.stream({ openid, msgId });
  let text = "";
  for await (const chunk of chunks) {
    text += chunk;
    await stream.update(text);
  }
  await stream.complete();
}
