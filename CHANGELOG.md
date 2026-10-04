# 更新日志

## 0.2.1

### 安全

修复 Webhook 签名预言机（高危）。`op:13` 回调地址校验与 `op:0` 事件验签使用同一把由 Bot Secret 派生的 Ed25519 密钥：前者签名 `event_ts + plain_token`，后者校验 `X-Signature-Timestamp + body`。旧实现不限制 `plain_token`，攻击者可以把伪造的事件 JSON 交给 `op:13` 换取合法签名，再当作 `op:0` 投递。同时没有时间戳新鲜度检查，截获的回调可以重放。

- `op:13` 只签名符合官方格式的材料：`plain_token` 为 `^[A-Za-z0-9_-]{1,128}$`（示例 `Arq0D5A61EgUu4OxUvOp`），`event_ts` 为 1–20 位数字（示例 `1725442341`）。否则返回 400，且不会带签名。签出的字符串因此不可能是事件 JSON。
- 官方校验请求不带 `X-Signature-*`（只有 `User-Agent` 与 `X-Bot-Appid`），缺省签名头时仍按文档应答。若这两个签名头都存在，则先验签并检查时间戳，失败返回 401。
- `op:0` 要求签名时间戳落在可配置窗口内，默认 ±5 分钟（`timestampToleranceMs`；`false` 或 `0` 关闭）。
- `op:0` 按事件 id 做短 TTL 去重，默认 10 分钟且不短于时间戳窗口。没有事件 id 时按 `事件类型:d.id`（否则 `d.message_id`）去重，不同类型共用同一个消息 id 不会被当成重放。重复请求仍返回 `200` 与正常的 `op:12` ACK，只跳过分发（平台拿不到 2xx 会重推）。默认进程内 LRU（`replayCacheSize`，默认 2048）；多实例用 `rememberEvent` 换成共享存储。过期时间戳仍返回 401。

`new Bot()` 与 `new WebhookHandler()` 增加上述可选项，不传则使用默认值，原有调用方式不用改。`skipSignatureVerify` 仍会跳过验签，并同时跳过时间戳检查。
