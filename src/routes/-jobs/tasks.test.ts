import { expect, test } from "vite-plus/test";
import type { JobStatus } from "~/server/jobs/functions";
import { taskGroups } from "./tasks";

const NOW = "2026-12-26T12:00:00.000Z";

type Account = JobStatus["sync"]["accounts"][number];

const account = (id: number, values: Partial<Account> = {}): Account => ({
  id,
  name: `账户 ${id}`,
  providerId: "gate",
  status: "active",
  busy: false,
  canSync: true,
  lastSuccessAt: undefined,
  lastError: undefined,
  nextAt: undefined,
  ...values,
});

function syncGroupOf(accounts: Account[]) {
  const idle = { busy: false, last: undefined };
  const status: JobStatus = {
    sync: { ...idle, nextAt: undefined, accounts },
    backfill: { ...idle, tasks: [] },
    prices: { ...idle, count: 0, nextAt: undefined, failing: [] },
    rates: { ...idle, nextAt: undefined },
    recompute: { ...idle, waiting: [] },
  };
  return taskGroups(status, NOW).find(({ key }) => key === "sync")!;
}

test("账户同步只列有问题的账户，停用的不算", () => {
  const group = syncGroupOf([
    account(1),
    account(2, { lastError: "平台在维护。" }),
    account(3, { status: "reauth_required", lastError: "key 不对。" }),
    account(4, { status: "disabled", lastError: "平台在维护。" }),
  ]);
  expect(group).toMatchObject({ note: "4 个账户", state: "2 个有问题", isProblem: true });
  expect(group.rows).toMatchObject([
    { name: "账户 2", state: "更新失败", reason: "平台在维护。" },
    { name: "账户 3", state: "需要重新连接", reason: "key 不对。" },
  ]);
});

test("没有列出来的账户正在更新时，也算在里面", () => {
  const some = syncGroupOf([account(1, { busy: true }), account(2)]);
  expect(some).toMatchObject({ busy: true, state: "正在更新 1 个", rows: [] });
  expect(some.actions).toMatchObject([{ label: "全部更新", disabled: false }]);
  const all = syncGroupOf([account(1, { busy: true }), account(2, { busy: true })]);
  expect(all.actions).toMatchObject([{ label: "全部更新", disabled: true }]);
});
