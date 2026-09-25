/**
 * 结构化错误类型。
 */

/** 平台 API 调用失败。 */
export class ApiError extends Error {
  override readonly name = "ApiError";

  constructor(
    message: string,
    /** HTTP 状态码；网络层错误时为 0。 */
    public readonly httpStatus: number,
    /** 请求路径。 */
    public readonly path: string,
    /** 业务错误码（响应体中的 code / err_code）。 */
    public readonly bizCode?: number,
    /** 平台返回的原始错误信息。 */
    public readonly bizMessage?: string,
  ) {
    super(message);
  }

  /** 是否属于限流错误。 */
  get isRateLimit(): boolean {
    return this.httpStatus === 429 || this.bizCode === 50002 || this.bizCode === 429;
  }

  /** 是否值得重试。 */
  get isRetryable(): boolean {
    return this.httpStatus === 0 || this.httpStatus === 429 || this.httpStatus >= 500;
  }
}

/** 参数校验失败。 */
export class ValidationError extends Error {
  override readonly name = "ValidationError";
}

/** 凭据缺失或失效。 */
export class CredentialError extends Error {
  override readonly name = "CredentialError";
}

/** 分块上传超过每日额度。 */
export class UploadDailyLimitExceededError extends Error {
  override readonly name = "UploadDailyLimitExceededError";

  constructor(
    public readonly fileSize: number,
    originalMessage: string,
  ) {
    super(originalMessage);
  }
}

/** 把未知异常转换为 Error。 */
export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
