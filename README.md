# ska-bot

> QQ 官方机器人 **Serverless SDK**（Webhook 模式）—— 无长驻进程、无状态、零运行时依赖，开箱即用于 Next.js / Vercel / 云函数。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen)](https://nodejs.org)

参考并融合了以下两个 MIT 项目的设计与协议实现：

- [tencent-connect/qqbot-nodejs](https://github.com/tencent-connect/qqbot-nodejs) —— 协议层客户端（HTTP / 消息 / 媒体 / 流式）
- [zhinjs/qq-official-bot](https://github.com/zhinjs/qq-official-bot) —— 服务化架构与消息段模型

## 设计目标

| 目标 | 说明 |
| --- | --- |
| **Serverless 优先** | 只支持 Webhook 接入。不建立长连接、不启动定时器、不驻留进程。 |
| **无状态** | 任意实例均可处理任意回调，可直接水平扩展；跨实例共享项（token、上传缓存）通过可插拔存储注入。 |
| **零运行时依赖** | 仅使用 Node 内置模块与全局 `fetch` / `crypto`，无第三方依赖。 |
| **能力完整** | 覆盖 QQ 开放平台对外全部能力：消息、媒体、频道、群聊、菜单、事件。 |
| **类型完备** | 纯 TypeScript 编写，全部接口带声明文件。 |

## 安装

```bash
npm install ska-bot
# 或
pnpm add ska-bot
```

要求 Node.js >= 18（依赖全局 `fetch` 与 `node:crypto` 的 Ed25519 支持）。

## 快速开始（Next.js App Router）

### 1. 创建 Bot 实例

```ts
// lib/bot.ts
import { Bot, segment } from "ska-bot";

export const bot = new Bot({
  appid: process.env.QQ_BOT_APPID!,
  secret: process.env.QQ_BOT_SECRET!,
  markdownSupport: true,   // 若机器人有 markdown 权限
  logger: "info",          // 或传入自定义 Logger
});

bot.on("message.private.friend", async (msg) => {
  await bot.sendMessage({
    scope: "c2c",
    targetId: msg.sender.user_id,
    message: segment.text(`echo: ${msg.plain_text}`),
    source: { id: msg.id },        // 被动回复，关联到触发消息
  });
});

bot.on("message.group.at", async (msg) => {
  await bot.group(msg.group_id!).send([
    segment.reply(msg.id),
    segment.at(msg.sender.user_id),
    segment.text(" 你好！"),
  ]);
});
```

### 2. 挂载 Webhook 路由

```ts
// app/api/qq/webhook/route.ts
import { createNextRouteHandler } from "ska-bot/next";
import { bot } from "@/lib/bot";

export const runtime = "nodejs";        // 必须：依赖 node:crypto
export const dynamic = "force-dynamic";

export const POST = createNextRouteHandler(bot);
```

也可以自行处理原生 `Request`：

```ts
import { handleNextRequest } from "ska-bot/next";

export async function POST(request: Request) {
  return handleNextRequest(bot, request);
}
```

### 3. 在 QQ 开放平台配置

1. 进入 [QQ 开放平台](https://q.qq.com) → 开发设置 → 消息接收方式
2. 选择 **HTTP 回调**，填写 `https://你的域名/api/qq/webhook`
3. 平台会下发 `op:13` 校验请求，SDK 自动完成 Ed25519 签名应答
4. 保存后即可收到事件推送

### 回调安全（0.2.1）

`op:13` 与 `op:0` 共用 Bot Secret 派生的 Ed25519 密钥：校验响应签的是 `event_ts + plain_token`，事件验签拼的是 `X-Signature-Timestamp + 原始 body`。SDK 因此不会对任意字符串签名。

- `plain_token` 必须匹配 `^[A-Za-z0-9_-]{1,128}$`（官方示例 `Arq0D5A61EgUu4OxUvOp`）
- `event_ts` 只能是 1–20 位数字（官方示例 `1725442341`）。它是待签名材料，不参与新鲜度判断
- 不符合时返回 400，响应里没有签名

官方校验请求只带 `User-Agent` 和 `X-Bot-Appid`，不带签名头，这种请求会照常应答。若同时带了 `X-Signature-Timestamp` 与 `X-Signature-Ed25519`，则先按事件验签规则校验，失败返回 401，不会回签名。

`op:0` 在验签通过后还有两道限制：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `timestampToleranceMs` | `300000`（±5 分钟） | 签名时间戳必须落在该窗口内。`false` 或 `0` 关闭 |
| `replayTtlMs` | `600000`（10 分钟，且不短于时间戳窗口） | 同一事件 id 只分发一次。没有事件 id 时按 `事件类型:d.id`（否则 `d.message_id`）去重，不同类型可以共用同一个消息 id。重复仍返回 `200` 与 `op:12` ACK，只跳过分发。`false` 或 `0` 关闭 |
| `replayCacheSize` | `2048` | 进程内 LRU 容量 |
| `rememberEvent` | 内置 LRU | `(key, ttlMs) => boolean`，返回 `true` 表示第一次见到。多实例请换成共享存储 |

`new Bot({ ... })` 与 `new WebhookHandler({ ... })` 使用同名可选项，不传则保持上表默认。`skipSignatureVerify: true` 只用于本地调试，会同时跳过时间戳检查。

进程内 LRU 看不到其他实例上的重放；时间戳窗口不依赖共享状态。跨实例去重请注入 `rememberEvent`。

## 其他部署形态

```ts
// 自建服务器 / 容器（内置 node:http 服务）
import { createNodeServer } from "ska-bot/node";
createNodeServer(bot, { port: 8080, path: "/api/qq/webhook" });

// Express
import { expressMiddleware } from "ska-bot/node";
app.post("/api/qq/webhook", expressMiddleware(bot));

// Koa
import { koaMiddleware } from "ska-bot/node";
router.post("/api/qq/webhook", koaMiddleware(bot));

// 云函数（以阿里云 FC 为例）
export const handler = async (req, resp) => {
  const body = Buffer.from(req.body, req.isBase64Encoded ? "base64" : "utf-8");
  const result = await bot.handleWebhook({ body, headers: req.headers });
  resp.setStatusCode(result.status);
  resp.setHeaders(result.headers);
  resp.send(result.body);
};
```

## 事件系统

事件名采用 `场景.类型.子类型` 的层级结构，订阅父级事件名会同时收到所有细分事件。

| 事件名 | 说明 |
| --- | --- |
| `message.private.friend` | 单聊消息（`C2C_MESSAGE_CREATE`） |
| `message.private.direct` | 频道私信消息 |
| `message.group` | 群聊消息（艾特模式：仅 @ 消息；全量模式：群内每条消息） |
| `message.group.at` | 群聊 @机器人 消息（**两种投递模式统一派发**） |
| `message.guild` | 频道 @机器人 消息 |
| `message.audit.pass` / `.reject` | 消息审核通过 / 拒绝 |
| `notice.friend.increase` / `.decrease` | 好友添加 / 删除 |
| `notice.friend.receive_open` / `.receive_close` | 主动消息开关 |
| `notice.group.increase` / `.decrease` | 机器人被拉入 / 移出群 |
| `notice.group.member.increase` / `.decrease` | 群成员加入 / 退出 |
| `notice.group.join_request` | 入群申请 |
| `notice.group.receive_open` / `.receive_close` | 群主动消息开关 |
| `notice.guild.increase` / `.update` / `.decrease` | 频道创建 / 更新 / 删除 |
| `notice.channel.increase` / `.update` / `.decrease` | 子频道创建 / 更新 / 删除 |
| `notice.channel.enter` / `.exit` | 音视频子频道进出 |
| `notice.guild.member.increase` / `.update` / `.decrease` | 频道成员变更 |
| `notice.reaction.add` / `.remove` | 消息表态 |
| `notice.forum.*` | 论坛帖子 / 评论事件 |
| `notice.action` | 按钮互动事件（含 `notice.friend.action` 等细分） |
| `interaction` | 按钮互动的便捷回调（含 `ctx.reply()`） |
| `raw_event` | 任何未被内置解析的网关事件 |

```ts
bot.on("message", (msg) => { /* 所有消息 */ });
bot.on("message.group", (msg) => { /* 群聊全部消息（含 @ 与非 @） */ });
bot.on("notice.group.member.increase", (event) => { /* 新成员入群 */ });
bot.on("raw_event", (ctx) => {
  console.log(ctx.eventType, ctx.data);
});
```

### 群聊消息的两种投递模式

QQ 平台对群消息有两种投递模式（由群主 / 群管理员在机器人资料页开关），SDK 会把它们归一成同一套事件与字段：

| | 艾特模式 | 获取群内全部消息 |
| --- | --- | --- |
| 触发 | 仅被 @ 时推 `GROUP_AT_MESSAGE_CREATE` | 群内每条消息推 `GROUP_MESSAGE_CREATE` |
| @ 消息的报文 | `content` 已去掉 @ 前缀；`mentions` **不含机器人自身** | `content` 保留 `<@openid>`；`mentions` 里有 `is_you: true` 的那一项 |
| 普通消息 | 不推送 | 照常推送 |

归一化后的统一语义：

- 被 @ 的消息统一派发 `message.group.at`（全量模式下也是），`sub_type` 为 `"at"`；普通群消息派发 `message.group`，`sub_type` 为 `"normal"`。
- `mentioned_me`：本条消息是否 @ 了机器人自己（艾特模式恒为 `true`）。
- `plain_text` / `message` 中**不含对机器人自己的 @**，两种模式下内容逐字节一致。
- `mentions`：平台下发的原始 @ 列表（含 `is_you`，官方文档未记载该字段）；`sender.bot` 标识作者是否为机器人。

> **0.2.0 行为变更**（升级时注意）：
> 1. 全量模式下被 @ 的消息改派 `message.group.at`（此前只派发 `message.group`），`sub_type` 变为 `"at"`；
> 2. `plain_text` / `message` 不再包含对机器人自己的 @（与艾特模式对齐）；
> 3. 同一事件名的监听器每次派发只触发一次（此前 `INTERACTION_CREATE` 会让 `notice` 父级触发多次）。

## 消息发送

### 消息段

```ts
import { segment, SegmentBuilder } from "ska-bot";

segment.text("文本");
segment.at("user_openid");          // 或 segment.at("all")
segment.face(4);                     // 系统表情 0~348
segment.image("https://example.com/a.png");   // 也支持本地路径 / base64 / Buffer
segment.video("./clip.mp4");
segment.audio(Buffer.from(audioBytes));
segment.markdown("# 标题");           // 或 segment.markdown("模板ID", [{ key, values }])
segment.reply("message_id");
segment.ark(37, [{ key: "k", value: "v" }]);
segment.embed("标题", "描述");         // 仅频道 / 频道私信
segment.buttons([[{ id: "b1", label: "按钮", type: 2, data: "按钮" }]]);
segment.link("channel_id");
```

链式写法：

```ts
new SegmentBuilder().reply(msg.id).at(msg.sender.user_id).text(" 你好").build();
```

### 发送方式

```ts
// 1) 实体链式调用
await bot.group(groupOpenid).send([segment.text("hi")]);
await bot.user(openid).send([segment.text("hi")]);
await bot.channel(channelId).send([segment.text("hi")]);
await bot.guild(guildId).createChannel({ name: "闲聊", type: 0 });

// 2) 统一入口（支持引用、主动消息、is_wakeup 等）
await bot.sendMessage({
  scope: "group",
  targetId: groupOpenid,
  message: [segment.reply(msgId), segment.text("回复")],
});

// 3) 在事件回调中直接使用 bot
bot.on("message.group.at", async (msg) => {
  await bot.group(msg.group_id!).send([
    segment.reply(msg.id),
    segment.at(msg.sender.user_id),
    segment.text(" 你好"),
  ]);
});
```

> **markdown 与 @ 的互斥规则**：QQ 平台的 `@提及`（`<qqbot-at-user>`）与系统表情
> 只在**纯文本** `content` 中渲染。因此当消息包含 @ / 表情 / 频道链接时，
> SDK 会自动保持文本类型（`msg_type=0`）；仅当消息是不含这些标记的纯文本
> 且机器人具备 markdown 权限时，才自动以 `msg_type=2` 发送。
> 需要强行走 markdown 时，请显式使用 `segment.markdown(...)`。

### 富媒体

```ts
// 自动路由：< 5MB 走单次上传，≥ 5MB 走分块上传
await bot.user(openid).send([segment.image(Buffer.from(bytes))]);
await bot.user(openid).send([segment.image("./big.png")]);

// 手动上传
const upload = await bot.upload({
  scope: "c2c",
  targetId: openid,
  fileType: MediaFileType.IMAGE,
  file: "./cat.png",
  onProgress: (sent, total) => console.log(`${sent}/${total}`),
});
```

### 流式消息（单聊）

```ts
const stream = bot.stream({ openid, msgId });

for await (const chunk of llmStream) {
  await stream.update(accumulated);   // replace 语义，传当前全文
}
await stream.complete();
```

### 其他

```ts
await bot.recallMessage("group", groupOpenid, messageId);
await bot.sendTyping(openid, { msgId, durationSec: 30 });
await bot.acknowledgeInteraction(interactionId, 0);
await bot.refreshToken();
```

### 一条消息回多条

平台允许对同一条入站消息发送最多 **5 条**被动回复，但要求每条使用
互不相同的 `msg_seq`。SDK 内部生成的 `msg_seq` 已在同一 `msg_id` 维度上递增，
连续发送多条不会撞号：

```ts
bot.on("message.group.at", async (msg) => {
  const group = bot.group(msg.group_id!);
  // 逐条发送，SDK 自动分配不重复的 msg_seq
  await group.send([segment.reply(msg.id), segment.text("第一条")]);
  await group.send([segment.reply(msg.id), segment.text("第二条")]);
  await group.send([segment.reply(msg.id), segment.text("第三条")]);
});
```

如需自行分配（例如并发发送），可用 `allocateMsgSeq` 预留一段连续序号：

```ts
import { allocateMsgSeq } from "ska-bot";

const seqs = allocateMsgSeq(msg.id, 3);   // [a, a+1, a+2]，互不相同
for (const [index, seq] of seqs.entries()) {
  await bot.messageApi.sendRaw("group", groupOpenid, {
    msg_id: msg.id,
    msg_seq: seq,
    content: `第 ${index + 1} 条`,
    msg_type: 0,
  });
}
```

## 中间件

Koa 洋葱模型；不调用 `next()` 即短路后续流程。

```ts
import {
  errorHandler, messageFilter, contentSanitizer, mentionGate,
  rateLimiter, concurrencyGuard, accessPolicy, quoteRef,
  historyBuffer, envelopeFormatter, typingIndicator, slashCommand,
} from "ska-bot";

bot.use(errorHandler({ reply: "服务开小差了，请稍后再试~" }));
// skipBotAuthor：过滤机器人（含其它机器人）发的消息。群 / 单聊场景的自回声请用这个——
// skipSelfEcho 依赖 selfId，而它与群内 openid 不同源，只对频道场景可靠。
bot.use(messageFilter({ skipSelfEcho: true, skipBotAuthor: true, dedupWindowMs: 5000 }));
bot.use(mentionGate({ requireMentionInGroup: true }));
bot.use(contentSanitizer({ stripBotMention: true }));   // 注意：必须在 mentionGate 之后
// appliesTo：只对满足条件的消息计数与限流。全量模式下用它放行「只入库不回复」的群消息，
// 避免闲聊挤占回复额度、也不让历史入库被限流静默丢弃。
bot.use(rateLimiter({
  perUser: { limit: 5, windowMs: 5000 },
  appliesTo: (ctx) => ctx.message.sub_type === "at" || ctx.message.message_type === "private",
}));

// 自定义中间件
bot.use(async (ctx, next) => {
  const start = Date.now();
  await next();
  ctx.log.info(`耗时 ${Date.now() - start}ms`);
});

// 指令
bot.use(slashCommand({ prefix: "/" }));
bot.on("message", async (ctx, msg) => {
  const command = ctx.state.command as ParsedCommand | undefined;
  if (command?.name === "echo") {
    await ctx.state.api.sendText(command.args.join(" "));
  }
});
```

> **顺序很重要**：`contentSanitizer` 会移除消息中的 `@机器人` 段，
> 因此 `mentionGate`（依赖 @ 判断是否响应）必须排在它之前。
> 推荐顺序：`errorHandler` → `messageFilter` → `rateLimiter` → `accessPolicy`
> → `mentionGate` → `contentSanitizer` → `quoteRef` → `historyBuffer`
> → `envelopeFormatter` → `typingIndicator` → `slashCommand`。
>
> Serverless 说明：内置中间件使用**实例级内存**保存状态（去重窗口、限流计数等）。
> 同一实例内有效；若需跨实例严格限流，请自行实现并注入外部存储。

## 服务层 API

当内置方法不够用时，可直接调用服务层：

```ts
// 群聊
await bot.groupService.getInfo(groupOpenid);
await bot.groupService.getMembers(groupOpenid);
await bot.groupService.removeMembers(groupOpenid, { member_openids: ["u1"] });
await bot.groupService.blockMembers(groupOpenid, ["u1"]);
await bot.groupService.getJoinRequests(groupOpenid);
await bot.groupService.approveJoinRequest(groupOpenid, memberOpenid, { op: "approve" });
await bot.groupService.muteMember(groupOpenid, memberOpenid, "1750000000");

// 频道
await bot.guildService.getList();
await bot.guildService.getMembers(guildId);
await bot.guildService.muteMember(guildId, userId, { seconds: 600 });
await bot.guildService.getRoles(guildId);
await bot.guildService.updateRolePermission(channelId, roleId, { add: "1" });
await bot.guildService.setAnnounce(guildId, channelId, messageId);
await bot.guildService.pinMessage(channelId, messageId);
await bot.guildService.createSchedule(channelId, schedule);
await bot.guildService.publishThread(channelId, "标题", "内容");
await bot.guildService.addReaction(channelId, messageId, "4");

// 菜单与指令面板
import { menu, panel } from "ska-bot";
await bot.menuPanelService.updateCustomMenu(
  menu.build(menu.sendMessage("菜单", "/help"), menu.link("官网", "https://example.com")),
);
await bot.menuPanelService.createCommandPanel({
  scope: "group",
  panel: panel.build([panel.command("签到"), panel.link("帮助", "https://example.com")]),
  target_type: "specific",
  group_openids: [groupOpenid],
});

// 机器人自身
await bot.botService.getSelfInfo();
await bot.botService.generateUrlLink({ callback_data: "abc" });
```

## Serverless 最佳实践

### 跨实例共享 token

默认 token 缓存在实例内存中。冷启动频繁时可注入外部存储（如 Upstash Redis）：

```ts
import { Redis } from "@upstash/redis";
import { Bot } from "ska-bot";
import type { TokenStore } from "ska-bot";

const redis = Redis.fromEnv();

const tokenStore: TokenStore = {
  async get(key) {
    return (await redis.get<string>(key)) ?? null;
  },
  async set(key, value, ttlSeconds) {
    await redis.set(key, value, { ex: ttlSeconds });
  },
};

export const bot = new Bot({
  appid: process.env.QQ_BOT_APPID!,
  secret: process.env.QQ_BOT_SECRET!,
  tokenStore,
});
```

### ACK 时机与后台任务

平台要求回调尽快返回 ACK。SDK 提供两种模式，由是否注入 `waitUntil` 决定：

| 模式 | 行为 | 适用场景 |
| --- | --- | --- |
| **默认**（不注入） | `await` 业务处理完成后再返回 ACK | 业务轻快（< 平台超时）。**Serverless 下最安全**：Vercel / Lambda 会在响应返回后冻结函数，未 await 的异步工作会丢失。 |
| **注入 `waitUntil`** | 立即返回 ACK，业务交给运行时保活 | 慢业务（大模型推理、多段补发消息、写日志落库），避免平台等待超时后重推事件。 |

```ts
// app/api/qq/webhook/route.ts
import { waitUntil } from "@vercel/functions";
import { createNextRouteHandler } from "ska-bot/next";
import { bot } from "@/lib/bot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 方案 A：注入 waitUntil —— 先 ACK，慢业务在后台继续
export const POST = createNextRouteHandler(bot, { waitUntil });
```

```ts
// 方案 B：不注入 —— 等业务完成再 ACK（默认，最稳妥）
export const POST = createNextRouteHandler(bot);
```

Next.js 原生方案（`next/server` 的 `after`）：

```ts
import { after } from "next/server";
bot.setWaitUntil((task) => after(() => task));
```

> **如何选择**：如果处理逻辑能在平台超时前完成，用默认模式；
> 如果会调用大模型等慢操作，用 `waitUntil` 模式，否则平台会因超时而重推事件
> （表现为同一条消息被处理多次）。

### 跨实例共享状态

以下两处状态默认保存在**实例内存**中，Serverless 多副本下为近似值。
注入 `KVStore` 即可跨实例共享：

```ts
import { Redis } from "@upstash/redis";
import { Bot, rateLimiter, messageFilter } from "ska-bot";
import type { KVStore } from "ska-bot";

const redis = Redis.fromEnv();

const store: KVStore = {
  async get(key) {
    return (await redis.get<string>(key)) ?? null;
  },
  async set(key, value, ttlSeconds) {
    await redis.set(key, value, { ex: ttlSeconds });
  },
  async delete(key) {
    await redis.del(key);
  },
};

export const bot = new Bot({
  appid: process.env.QQ_BOT_APPID!,
  secret: process.env.QQ_BOT_SECRET!,
});

// 去重：注入后平台重推的同一条消息在任何实例上都能被识别
bot.use(messageFilter({ store, dedupWindowMs: 5000 }));

// 限流：注入后计数跨实例累计
bot.use(rateLimiter({ store, perUser: { limit: 5, windowMs: 5000 } }));
```

> token 缓存同样支持外部存储，见下方 `tokenStore`。
>
> 存储故障不会阻断消息处理：SDK 会自动降级为内存实现并记录告警。

### 环境变量

```
QQ_BOT_APPID=你的AppID
QQ_BOT_SECRET=你的AppSecret
```

## 项目结构

```
src/
├── bot.ts                  # Bot 门面（核心入口）
├── index.ts                # 包导出
├── next.ts                 # Next.js App Router 适配
├── node.ts                 # node:http / Express / Koa 适配
├── constants.ts            # 协议常量（opcode / intent / 事件名 / 枚举）
├── types.ts                # 协议类型
├── streaming.ts            # 单聊流式消息会话
├── errors.ts / logger.ts   # 错误与日志
├── webhook/                # 验签、op:13 校验、时间戳窗口、事件去重
├── core/                   # HTTP 客户端、token、重试、路由
├── message/                # 消息段、构建器、解析器
├── events/                 # 事件注册表与类型
├── middleware/             # 中间件管线与内置中间件
├── services/               # 消息/媒体/群聊/频道/菜单/机器人 服务
├── entities/               # 群/用户/子频道/频道/私信 实体
├── storage/                # 可插拔 KV
└── utils/                  # 通用工具
```

## 与参考项目的关系

- **协议正确性**：Ed25519 签名规则、`msg_seq` 生成、分块上传四步流程、
  流式消息 `index`/`stream_msg_id` 语义，均对照 `qqbot-nodejs` 实现。
- **上层模型**：消息段 `{ type, data }`、`segment` 工厂、`Sendable` 类型、
  事件注册表与层级事件名，均对照 `qq-official-bot` 设计。
- **差异化**：本项目**只保留 Webhook**，移除 WebSocket 与长驻进程相关逻辑，
  并针对无状态运行做了取舍（显式外部存储、单次调用内完成分块上传）。

## 许可

MIT

## 参考项目许可

- tencent-connect/qqbot-nodejs —— MIT
- zhinjs/qq-official-bot —— MIT
