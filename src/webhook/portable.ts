/**
 * Webhook 能力的统一对外契约。
 *
 * `Bot` 与底层 `WebhookHandler` 都实现该接口，因此适配器可以
 * 面向接口编程，不依赖具体实现。
 */

import type { WebhookRequest, WebhookResponse } from "./handler.js";

/** 能够处理 Webhook 请求的对象。 */
export interface WebhookCapable {
  handleWebhook(request: WebhookRequest): Promise<WebhookResponse>;
}
