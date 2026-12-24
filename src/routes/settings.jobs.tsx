import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import {
  cancelBackfill,
  resumeBackfill,
  syncAllSources,
  syncSource,
} from "~/server/accounts/functions";
import { type Run, loadJobs, rerunJob } from "~/server/jobs/functions";
import { Button } from "~/ui/button";
import { Checkbox } from "~/ui/checkbox";
import { formatClock, formatDuration, formatMoment, formatUpcoming } from "~/ui/format";
import { Notice } from "~/ui/notice";
import { Pagination } from "~/ui/pagination";
import { Segmented } from "~/ui/segmented";
import { type Column, Table } from "~/ui/table";
import {
  type StatusRow,
  type TaskAction,
  type TaskGroup,
  kindLabels,
  taskGroups,
} from "./-jobs/tasks";
import { refreshWhile } from "./-sources/submit";
import { tagSchema } from "./-tags/tag-schema";

const kinds = ["sync", "backfill", "prices", "rates", "recompute"] as const;

export const Route = createFileRoute("/settings/jobs")({
  validateSearch: z.object({
    kind: z.enum(kinds).optional().catch(undefined),
    failed: z.boolean().optional().catch(undefined),
    page: z.number().int().positive().optional().catch(undefined),
    // 这一页不筛选，保留它是为了回到其他页面时继续按同一个标签筛选。
    tag: tagSchema.catch(undefined),
  }),
  loaderDeps: ({ search: { kind, failed, page } }) => ({
    kind,
    onlyFailed: failed ?? false,
    page: page ?? 1,
  }),
  loader: ({ deps }) => loadJobs({ data: deps }),
  component: JobsPage,
});

function JobsPage() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const [message, setMessage] = createSignal<string>();
  const groups = () => taskGroups(data().status, data().now);
  const isBusy = () => groups().some((group) => group.busy || group.rows.some((row) => row.busy));

  refreshWhile(isBusy, 2_000);
  // 定时任务随时可能开始，所以空闲时也刷新，只是慢一些。
  refreshWhile(() => !isBusy(), 30_000);

  const run = async (action: TaskAction) => {
    setMessage(undefined);
    try {
      const error = await perform(action);
      setMessage(error);
    } catch {
      setMessage("没有成功，请检查网络后重试。");
    }
    await router.invalidate();
  };

  return (
    <>
      <Link to="/settings" class="text-accent hover:underline">
        ← 设置
      </Link>
      <h1 class="mt-3 text-title font-semibold">后台任务</h1>
      <p class="mt-1 text-muted">这些任务会自动执行，失败了也会自动重试，一般不用管。</p>
      <Show when={message()}>
        <div class="mt-4">
          <Notice action={<Button onClick={() => setMessage(undefined)}>知道了</Button>}>
            {message()}
          </Notice>
        </div>
      </Show>
      <div class="mt-3">
        <Table
          label="后台任务"
          columns={statusColumns(() => data().now, run)}
          groups={groups()}
          rowKey={(row) => row.key}
        />
      </div>
      <History />
    </>
  );
}

/** 执行一个操作，返回不能执行的原因。 */
async function perform(action: TaskAction) {
  switch (action.type) {
    case "sync":
      return (await syncSource({ data: { accountId: action.accountId } })).error;
    case "sync-all":
      await syncAllSources();
      return undefined;
    case "resume-backfill":
      return (await resumeBackfill({ data: { accountId: action.accountId } })).error;
    case "stop-backfill":
      await cancelBackfill({ data: { accountId: action.accountId } });
      return undefined;
    case "rerun":
      await rerunJob({ data: { kind: action.kind, onlyFailed: action.onlyFailed } });
      return undefined;
  }
}

function Actions(props: { of: TaskGroup | StatusRow; run: (action: TaskAction) => unknown }) {
  return (
    <span class="inline-flex flex-wrap justify-end gap-x-3 gap-y-1 font-normal">
      <For each={props.of.actions} keyed={({ label }) => label}>
        {(item) => (
          <Button
            variant="text"
            disabled={item().disabled}
            onClick={() => props.run(item().action)}
          >
            {item().label}
          </Button>
        )}
      </For>
    </span>
  );
}

/** 状态和它的原因。 */
function State(props: { of: TaskGroup | StatusRow }) {
  return (
    <span class="font-normal">
      <span class={props.of.isProblem ? "text-warn" : "text-muted"}>{props.of.state}</span>
      <Show when={props.of.reason}>
        <span class="block text-caption break-words whitespace-pre-line text-muted">
          {props.of.reason}
        </span>
      </Show>
    </span>
  );
}

const statusColumns = (
  now: () => string,
  run: (action: TaskAction) => unknown,
): Column<StatusRow, TaskGroup>[] => {
  const last = (at: string | undefined) => (
    <span class="font-normal whitespace-nowrap text-muted">
      {at ? formatMoment(at, now()) : "—"}
    </span>
  );
  const next = (at: string | undefined) => (
    <span class="font-normal whitespace-nowrap text-muted">
      {at ? formatUpcoming(at, now()) : "—"}
    </span>
  );
  return [
    {
      header: "任务",
      group: (group) => (
        <>
          {kindLabels[group().key]}
          <Show when={group().note}>
            <span class="block text-caption font-normal text-muted">{group().note}</span>
          </Show>
        </>
      ),
      cell: (row) => (
        <Show when={row().platform} fallback={row().name}>
          {(platform) => (
            <Link to="/sources" search={{ platform: platform() }} class="hover:underline">
              {row().name}
            </Link>
          )}
        </Show>
      ),
    },
    {
      header: "状态",
      group: (group) => <State of={group()} />,
      cell: (row) => <State of={row()} />,
    },
    {
      header: "上次",
      hideNarrow: true,
      group: (group) => last(group().lastAt),
      cell: (row) => last(row().lastAt),
    },
    {
      header: "下次",
      hideNarrow: true,
      group: (group) => next(group().nextAt),
      cell: (row) => next(row().nextAt),
    },
    {
      header: "操作",
      numeric: true,
      group: (group) => <Actions of={group()} run={run} />,
      cell: (row) => <Actions of={row()} run={run} />,
    },
  ];
};

const filters = [
  { value: "all", label: "全部" },
  ...kinds.map((kind) => ({ value: kind, label: kindLabels[kind] })),
] as const;

function History() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const history = () => data().history;
  /** 换了筛选条件就回到第一页。 */
  const change = (next: { kind?: (typeof kinds)[number]; failed?: boolean; page?: number }) =>
    navigate({
      to: "/settings/jobs",
      search: { ...search(), page: undefined, ...next },
      resetScroll: false,
    });
  return (
    <section class="mt-10">
      <h2 class="text-title font-semibold">运行记录</h2>
      <p class="mt-1 text-muted">保留 14 天。</p>
      <div class="mt-3 mb-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div class="max-w-full overflow-x-auto">
          <Segmented
            label="任务"
            options={filters}
            value={search().kind ?? "all"}
            onChange={(kind) => change({ kind: kind === "all" ? undefined : kind })}
          />
        </div>
        <Checkbox
          label="只看没有完全成功的"
          checked={search().failed ?? false}
          onChange={(failed) => change({ failed: failed || undefined })}
        />
      </div>
      <Show when={history().count > 0} fallback={<p class="text-muted">没有符合条件的记录。</p>}>
        <Table
          label="运行记录"
          columns={runColumns(() => data().now)}
          rows={history().runs}
          rowKey={(run) => String(run.id)}
        />
      </Show>
      <Show when={history().pageCount > 1}>
        <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span class="text-caption text-muted">共 {history().count} 条</span>
          <Pagination
            label="运行记录分页"
            page={history().page}
            pageCount={history().pageCount}
            onChange={(page) => change({ page: page === 1 ? undefined : page })}
          />
        </div>
      </Show>
    </section>
  );
}

const outcomes = {
  success: "成功",
  partial: "部分成功",
  failure: "失败",
  interrupted: "中断，应用当时停止了",
};
const units: Partial<Record<Run["kind"], string>> = {
  prices: "个资产",
  recompute: "个账户",
  backfill: "天",
};

/** 例如“部分成功 · 22 个资产，1 个失败”。 */
function resultOf({ kind, outcome, done, failed }: Run) {
  if (!outcome) return "正在运行…";
  const unit = units[kind];
  const counts = [
    unit && done > 0 && `${done} ${unit}`,
    // 补历史是按天算的，停在哪天看原因就行。
    outcome === "partial" && kind !== "backfill" && `${failed} 个失败`,
  ].filter(Boolean);
  return [outcomes[outcome], counts.join("，")].filter(Boolean).join(" · ");
}

const runColumns = (now: () => string): Column<Run>[] => [
  {
    header: "时间",
    cell: (run) => <span class="whitespace-nowrap">{formatClock(run().startedAt, now())}</span>,
  },
  {
    header: "任务",
    cell: (run) => (
      <>
        <span class="whitespace-nowrap">{kindLabels[run().kind]}</span>
        <Show when={run().account}>
          <span class="block text-caption text-muted">{run().account}</span>
        </Show>
      </>
    ),
  },
  {
    header: "结果",
    cell: (run) => (
      <>
        <span
          class={
            run().outcome === "partial" || run().outcome === "failure" ? "text-warn" : "text-muted"
          }
        >
          {resultOf(run())}
        </span>
        <Show when={run().error}>
          <span class="block text-caption break-words whitespace-pre-line text-muted">
            {run().error}
          </span>
        </Show>
      </>
    ),
  },
  {
    header: "用时",
    numeric: true,
    hideNarrow: true,
    cell: (run) => (
      <span class="text-muted">
        <Show when={run().duration !== undefined} fallback="—">
          {formatDuration(run().duration ?? 0)}
        </Show>
      </span>
    ),
  },
];
