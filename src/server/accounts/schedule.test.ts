import { expect, test } from "vite-plus/test";
import { CredentialsError, RateLimitedError, TemporaryError } from "../providers/errors";
import { planNextSync, syncInterval } from "./schedule";

const now = new Date("2026-12-24T00:00:00Z");
const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
const provider = { every: 60, minInterval: 5 };
const account = { schedule: "default" as const, failureCount: 0 };

test("用户设置优先于平台默认值，但不低于平台允许的最短间隔", () => {
  const minute = 60_000;
  expect(syncInterval("default", { every: 360, minInterval: 5 })).toBe(360 * minute);
  expect(syncInterval("hourly", { every: 360, minInterval: 5 })).toBe(60 * minute);
  expect(syncInterval("hourly", { every: 1440, minInterval: 720 })).toBe(720 * minute);
  expect(syncInterval("manual", provider)).toBeUndefined();
});

test("成功后按频率安排下一次，手动账户不安排", () => {
  expect(planNextSync({ ...account, failureCount: 3 }, provider, now)).toEqual({
    nextSyncAt: minutes(60),
    blockedUntil: minutes(5),
    failureCount: 0,
  });
  expect(planNextSync({ ...account, schedule: "manual" }, provider, now).nextSyncAt).toBeNull();
});

test("临时故障逐次加长等待，不超过正常间隔", () => {
  const error = new TemporaryError("超时");
  const next = (failureCount: number) =>
    planNextSync({ ...account, failureCount }, { every: 60, minInterval: 1 }, now, error);
  expect([0, 1, 2, 3, 10].map((count) => next(count).nextSyncAt)).toEqual(
    [1, 2, 4, 8, 60].map(minutes),
  );
  expect(next(4).failureCount).toBe(5);
});

test("被限流时等到平台要求的时间，手动更新也要等", () => {
  const error = new RateLimitedError("太频繁", minutes(30));
  expect(planNextSync(account, provider, now, error)).toMatchObject({
    nextSyncAt: minutes(30),
    blockedUntil: minutes(30),
  });
});

test("凭证失效后不再自动更新", () => {
  const error = new CredentialsError("已失效");
  expect(planNextSync(account, provider, now, error).nextSyncAt).toBeNull();
});
