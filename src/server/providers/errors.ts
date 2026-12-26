import type { DailyQuota } from "./types";

/** 凭证失效。停止自动重试，等用户手动更新或重新连接。 */
export class CredentialsError extends Error {
  readonly kind = "credentials";
}

/** 被平台限流。到 retryAt 之前不再请求。 */
export class RateLimitedError extends Error {
  readonly kind = "rate_limited";
  constructor(
    message: string,
    readonly retryAt: Date,
    readonly quota?: DailyQuota,
  ) {
    super(message);
  }
}

/** 网络或平台的临时故障。退避后重试。 */
export class TemporaryError extends Error {
  readonly kind = "temporary";
}

/** 行情源明确回答没有这个资产的行情，不是故障。以后可能会有，所以仍持有的照常重试。 */
export class NoQuotesError extends TemporaryError {}

export type ProviderError = CredentialsError | RateLimitedError | TemporaryError;

/** 没有归类的错误按临时故障处理。原始信息可能带有凭证，所以只记日志，不展示。 */
export function toProviderError(error: unknown): ProviderError {
  if (
    error instanceof CredentialsError ||
    error instanceof RateLimitedError ||
    error instanceof TemporaryError
  ) {
    return error;
  }
  return new TemporaryError("更新时出现意外错误，稍后会重试。", { cause: error });
}
