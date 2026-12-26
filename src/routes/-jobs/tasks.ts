import type { JobStatus, Run } from "~/server/jobs/functions";
import { formatClock, formatDate } from "~/ui/format";

export const kindLabels: Record<Run["kind"], string> = {
  sync: "账户同步",
  backfill: "补历史",
  prices: "价格",
  rates: "汇率",
  recompute: "每日数据",
};

export type TaskAction =
  | { type: "sync" | "resume-backfill" | "stop-backfill"; accountId: number }
  | { type: "sync-all" }
  | { type: "rerun"; kind: "prices" | "rates" | "recompute"; onlyFailed?: boolean };

/** 任务和它下面的每一项都有的内容。 */
interface Status {
  busy: boolean;
  state: string;
  isProblem?: boolean;
  /** 出了什么问题。 */
  reason?: string;
  lastAt?: string;
  nextAt?: string;
  actions: { label: string; action: TaskAction; disabled?: boolean }[];
}

/** 一个账户，或者一类问题。 */
export interface StatusRow extends Status {
  key: string;
  name: string;
  /** 是账户时，数据源页按这个平台筛选就能找到它。 */
  platform?: string;
}

export interface TaskGroup extends Status {
  key: Run["kind"];
  note?: string;
  rows: StatusRow[];
}

const outcomes = { success: "正常", partial: "部分失败", failure: "失败", interrupted: "上次中断" };

/** 根据最近一次运行给出状态。 */
function stateOf({ busy, last }: Pick<JobStatus["rates"], "busy" | "last">) {
  const isProblem = !busy && (last?.outcome === "partial" || last?.outcome === "failure");
  return {
    busy,
    isProblem,
    state: busy ? "正在运行…" : last ? outcomes[last.outcome] : "还没有运行过",
    lastAt: last?.at,
  };
}

/** 只列有问题的账户，其余的在数据源页看。 */
function syncGroup({ accounts, nextAt, last }: JobStatus["sync"]): TaskGroup {
  const failing = accounts.filter(
    ({ status, lastError }) =>
      status === "reauth_required" || (status === "active" && lastError !== undefined),
  );
  const rows = failing.map((account): StatusRow => {
    const settled = account.status === "reauth_required" ? "需要重新连接" : "更新失败";
    return {
      key: `sync-${account.id}`,
      name: account.name,
      platform: account.providerId,
      busy: account.busy,
      state: account.busy ? "正在更新…" : settled,
      isProblem: !account.busy,
      reason: account.lastError,
      lastAt: account.lastSuccessAt,
      nextAt: account.nextAt,
      actions: account.canSync
        ? [
            {
              label: "更新",
              action: { type: "sync", accountId: account.id },
              disabled: account.busy,
            },
          ]
        : [],
    };
  });
  const busy = accounts.filter((account) => account.busy).length;
  const problems = rows.filter((row) => row.isProblem).length;
  return {
    key: "sync",
    note: accounts.length > 0 ? `${accounts.length} 个账户` : undefined,
    rows,
    busy: busy > 0,
    state:
      accounts.length === 0
        ? "没有需要同步的账户"
        : busy > 0
          ? `正在更新 ${busy} 个`
          : problems > 0
            ? `${problems} 个有问题`
            : "正常",
    isProblem: busy === 0 && problems > 0,
    lastAt: last?.at,
    nextAt,
    actions: accounts.some(({ status }) => status === "active")
      ? [{ label: "全部更新", action: { type: "sync-all" }, disabled: busy === accounts.length }]
      : [],
  };
}

function backfillGroup({ tasks, last }: JobStatus["backfill"]): TaskGroup {
  const rows = tasks.map((task): StatusRow => {
    const { accountId, lastError, busy, isPaused, retryAt } = task;
    const reached = task.reached ? `，已到 ${formatDate(task.reached)}` : "";
    const isProblem = !busy && lastError !== undefined;
    return {
      key: `backfill-${accountId}`,
      name: task.name,
      busy,
      state: busy
        ? `正在补到 ${formatDate(task.since)}${reached}`
        : isPaused
          ? "账户恢复后接着补"
          : isProblem
            ? `上次没有成功${reached}`
            : "等待开始",
      isProblem,
      reason: isProblem ? lastError : undefined,
      nextAt: retryAt,
      actions: [
        ...(isProblem && !isPaused
          ? [{ label: "重试", action: { type: "resume-backfill" as const, accountId } }]
          : []),
        { label: "停止", action: { type: "stop-backfill", accountId } },
      ],
    };
  });
  return {
    key: "backfill",
    rows,
    busy: rows.some((row) => row.busy),
    state: rows.length === 0 ? "没有要补的" : `${rows.length} 个账户没有补完`,
    lastAt: last?.at,
    actions: [],
  };
}

const SHOWN_NAMES = 6;

function pricesGroup(
  { failing, count, nextAt, ...status }: JobStatus["prices"],
  now: string,
): TaskGroup {
  const { busy } = status;
  const failed = failing.reduce((total, { names }) => total + names.length, 0);
  return {
    key: "prices",
    note: `${count} 个资产`,
    ...stateOf(status),
    // 最近一轮可能只更新了几个，所以看现在还有多少没有取到。
    isProblem: !busy && failed > 0,
    state: busy
      ? "正在运行…"
      : failed > 0
        ? `${failed} 个没有取到`
        : status.last
          ? "正常"
          : "还没有运行过",
    nextAt,
    rows: failing.map(({ message, names, since }) => ({
      key: `prices-${message}`,
      name:
        names.length > SHOWN_NAMES
          ? `${names.slice(0, SHOWN_NAMES).join("、")} 等 ${names.length} 个`
          : names.join("、"),
      busy: false,
      state: since ? `从${formatClock(since, now)} 开始没有取到，沿用旧价格` : "沿用旧价格",
      isProblem: true,
      reason: message,
      actions: [],
    })),
    actions: [
      ...(failed > 0
        ? [
            {
              label: "重试失败的",
              action: { type: "rerun", kind: "prices", onlyFailed: true } as const,
              disabled: busy,
            },
          ]
        : []),
      { label: "全部更新", action: { type: "rerun", kind: "prices" }, disabled: busy },
    ],
  };
}

function ratesGroup({ nextAt, ...status }: JobStatus["rates"]): TaskGroup {
  const state = stateOf(status);
  return {
    key: "rates",
    ...state,
    reason: state.isProblem ? status.last?.error : undefined,
    nextAt,
    rows: [],
    actions: [{ label: "更新", action: { type: "rerun", kind: "rates" }, disabled: status.busy }],
  };
}

function recomputeGroup({ waiting, ...status }: JobStatus["recompute"]): TaskGroup {
  const state = stateOf(status);
  return {
    key: "recompute",
    note: "有新数据时自动重算",
    ...state,
    ...(waiting.length > 0 && !status.busy && { state: `${waiting.length} 个账户等待重算` }),
    reason: state.isProblem ? status.last?.error : undefined,
    rows: [],
    actions:
      waiting.length > 0
        ? [
            {
              label: "马上重算",
              action: { type: "rerun", kind: "recompute" },
              disabled: status.busy,
            },
          ]
        : [],
  };
}

export const taskGroups = (status: JobStatus, now: string): TaskGroup[] => [
  syncGroup(status.sync),
  backfillGroup(status.backfill),
  pricesGroup(status.prices, now),
  ratesGroup(status.rates),
  recomputeGroup(status.recompute),
];
