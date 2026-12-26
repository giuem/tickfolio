import { Link, createFileRoute } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay } from "~/server/display";
import { getIncomeReport } from "~/server/portfolio/incomes";
import { present } from "~/server/portfolio/present";
import { readConsistently } from "~/server/portfolio/read";
import { resolveTag } from "~/server/portfolio/scope";
import { getProvider } from "~/server/providers/registry";
import { DisplayScope } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { formatDate } from "~/ui/format";
import { IncomeChart } from "~/ui/income-chart";
import { Money } from "~/ui/money";
import { Segmented } from "~/ui/segmented";
import { type Column, Table } from "~/ui/table";
import { TagFilter } from "./-tags/tag-filter";
import { tagSchema } from "./-tags/tag-schema";

const loadIncome = createServerFn({ method: "GET" })
  .validator(z.object({ tag: tagSchema }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const { filter, report } = await readConsistently(getDb(), async (tx) => {
      const { tag, scope, tags } = await resolveTag(tx, data.tag);
      return {
        filter: { tag: tag?.id, tags },
        report: await getIncomeReport(tx, settings.currency, getProvider, scope),
      };
    });
    return { settings, filter, report: present(report, settings) };
  });

export const Route = createFileRoute("/income")({
  validateSearch: z.object({ tag: tagSchema.catch(undefined) }),
  loaderDeps: ({ search }) => ({ tag: search.tag }),
  loader: ({ deps }) => loadIncome({ data: deps }),
  component: IncomePage,
});

type Report = Extract<Awaited<ReturnType<typeof loadIncome>>["report"], { state: "ready" }>;
type AssetIncome = Report["assets"][number];

const SOURCES = "目前只有长桥和 IBKR 会给出分红、利息和手续费的记录。";

function IncomePage() {
  const data = Route.useLoaderData();
  const ready = () => {
    const { report } = data();
    return report.state === "ready" && report;
  };
  return (
    <DisplayScope settings={data().settings}>
      <TagFilter filter={data().filter} />
      <Show
        when={ready()}
        fallback={<EmptyPage title="分红和利息" message={`还没有记录。${SOURCES}`} />}
      >
        {(report) => <Content report={report()} />}
      </Show>
      <Show when={data().report.pending.length > 0}>
        <p class="mt-4 text-caption text-muted">
          {data().report.pending.join("、")}的记录还没有取全，下次更新成功后会补上。{" "}
          <Link to="/sources" class="text-accent hover:underline">
            查看数据源
          </Link>
        </p>
      </Show>
    </DisplayScope>
  );
}

const periods = [
  { value: "year", label: "近 1 年" },
  { value: "all", label: "全部" },
] as const;

function Content(props: { report: Report }) {
  const [period, setPeriod] = createSignal<"year" | "all">("year");
  const figures = () => {
    const totals = props.report[period()];
    return [
      { label: "分红（税前）", value: totals.dividend },
      { label: "预扣税", value: totals.tax },
      { label: "利息", value: totals.interest },
      { label: "手续费", value: totals.fee },
    ];
  };
  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">分红和利息</h1>
        <Segmented label="时间" options={periods} value={period()} onChange={setPeriod} />
      </div>
      <p class="mt-1 text-caption text-muted">
        从 {formatDate(props.report.since)}算起。{SOURCES}
        IBKR 的交易佣金不在里面，算在总览的“买卖价差和其他”。
      </p>
      <dl class="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
        <For each={figures()} keyed={(item) => item.label}>
          {(item) => (
            <div class="bg-subtle px-4 py-3 sm:px-5 sm:py-4">
              <dt class="text-caption text-muted">{item().label}</dt>
              <dd class="mt-1 text-xl leading-tight font-semibold tracking-[-0.02em]">
                <Money value={item().value} signed cents="normal" />
              </dd>
            </div>
          )}
        </For>
      </dl>
      <Show when={props.report.months.length > 0}>
        <section class="mt-8">
          <h2 class="text-title font-semibold">
            每月收入
            <span class="ml-2 text-control font-normal text-muted">最近 24 个月</span>
          </h2>
          <div class="mt-3">
            <IncomeChart months={props.report.months} label="最近 24 个月的分红和利息" />
          </div>
        </section>
      </Show>
      <Show when={props.report.assets.length > 0}>
        <section class="mt-8">
          <h2 class="text-title font-semibold">分红来自哪些资产</h2>
          <p class="text-caption text-muted">没有扣税，因为长桥没有说明每笔税对应哪次分红。</p>
          <div class="mt-2">
            <Table
              label="各资产的分红"
              columns={assetColumns}
              rows={props.report.assets}
              rowKey={(row) => String(row.id)}
            />
          </div>
        </section>
      </Show>
    </>
  );
}

const assetColumns: Column<AssetIncome>[] = [
  {
    header: "资产",
    cell: (row) => (
      <>
        <Show when={row().id} fallback={row().name}>
          {(id) => (
            <Link
              to="/holdings/$instrumentId"
              params={{ instrumentId: String(id()) }}
              search={({ tag }: { tag?: number }) => (tag ? { tag } : {})}
              class="hover:text-accent hover:underline"
            >
              {row().name}
            </Link>
          )}
        </Show>
        <span class="block text-caption text-muted">{row().symbol}</span>
      </>
    ),
  },
  { header: "近 1 年", numeric: true, cell: (row) => <Money value={row().year} cents="normal" /> },
  { header: "累计", numeric: true, cell: (row) => <Money value={row().all} cents="normal" /> },
  { header: "次数", numeric: true, hideNarrow: true, cell: (row) => row().count },
  { header: "最近一次", numeric: true, hideNarrow: true, cell: (row) => row().last },
];
