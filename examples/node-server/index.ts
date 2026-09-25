import { Bot, segment, errorHandler, contentSanitizer, mentionGate } from "ska-bot";

/**
 * 独立进程示例（自建服务器 / Docker 容器）。
 *
 * 运行：
 *   QQ_BOT_APPID=xxx QQ_BOT_SECRET=yyy npx tsx examples/node-server/index.ts
 */

const bot = new Bot({
  appid: process.env.QQ_BOT_APPID ?? "",
  secret: process.env.QQ_BOT_SECRET ?? "",
  markdownSupport: process.env.QQ_BOT_MARKDOWN === "1",
  logger: "info",
});

bot.use(errorHandler());
bot.use(contentSanitizer({ stripBotMention: true }));
bot.use(mentionGate({ requireMentionInGroup: true }));

bot.on("message.group.at", async (msg) => {
  await bot.group(msg.group_id!).send([
    segment.reply(msg.id),
    segment.at(msg.sender.user_id),
    segment.text(` 收到：${msg.plain_text}`),
  ]);
});

bot.on("message.private.friend", async (msg) => {
  await bot.user(msg.sender.user_id).send([segment.text(`echo: ${msg.plain_text}`)]);
});

// 使用 /node 子路径的适配器（按需选择其一）
import { createNodeServer, expressMiddleware, koaMiddleware } from "../src/node.js";

void expressMiddleware;
void koaMiddleware;

const server = createNodeServer(bot, {
  port: Number(process.env.PORT ?? 8080),
  path: "/api/qq/webhook",
});

server.on("listening", () => {
  console.log(`[ska-bot] 监听 http://0.0.0.0:${process.env.PORT ?? 8080}/api/qq/webhook`);
});
