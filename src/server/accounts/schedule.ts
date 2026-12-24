import type { accounts } from "../db/schema";
import type { ProviderError } from "../providers/errors";
import type { PositionProvider } from "../providers/types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Account = Pick<typeof accounts.$inferSelect, "schedule" | "failureCount">;
type Schedule = PositionProvider["schedule"];

/** 两次自动更新的间隔。用户设置优先，但不会比平台允许的更频繁。 */
export function syncInterval(schedule: Account["schedule"], provider: Schedule) {
  const choices = { default: provider.every * MINUTE, hourly: HOUR, daily: DAY, manual: undefined };
  const interval = choices[schedule];
  return interval && Math.max(interval, provider.minInterval * MINUTE);
}

/** 还要等多久，例如“5 分钟”。 */
export function waitFor(retryAt: Date) {
  const seconds = Math.max(1, Math.ceil((retryAt.getTime() - Date.now()) / 1000));
  return seconds > 90 ? `${Math.ceil(seconds / 60)} 分钟` : `${seconds} 秒`;
}

const after = (now: Date, delay: number) => new Date(now.getTime() + delay);

/** 根据这次更新的结果，决定下次什么时候更新。 */
export function planNextSync(
  account: Account,
  provider: Schedule,
  now: Date,
  error?: ProviderError,
) {
  const interval = syncInterval(account.schedule, provider);
  const blockedUntil = after(now, provider.minInterval * MINUTE);
  if (!error) {
    return { nextSyncAt: interval ? after(now, interval) : null, blockedUntil, failureCount: 0 };
  }
  const failureCount = account.failureCount + 1;
  switch (error.kind) {
    case "credentials":
      return { nextSyncAt: null, blockedUntil: null, failureCount };
    case "rate_limited": {
      const retryAt = error.retryAt > blockedUntil ? error.retryAt : blockedUntil;
      return { nextSyncAt: retryAt, blockedUntil: retryAt, failureCount };
    }
    case "temporary": {
      // 1、2、4、8 分钟……最长不超过正常的更新间隔。
      const backoff = Math.min(MINUTE * 2 ** (failureCount - 1), interval ?? DAY);
      const retryAt = after(now, backoff);
      return {
        nextSyncAt: retryAt > blockedUntil ? retryAt : blockedUntil,
        blockedUntil,
        failureCount,
      };
    }
  }
}
