import { Link, createFileRoute, useNavigate, useRouterState } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import type { JSX } from "@solidjs/web";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay } from "~/server/display";
import { getOverview } from "~/server/portfolio/overview";
import { present } from "~/server/portfolio/present";
import { isPreset, overviewRange, type OverviewRange, type Range } from "~/server/portfolio/ranges";
import { getProvider } from "~/server/providers/registry";
import { filterInput, filterSearch, keepFilter } from "~/ui/account-filter";
import { AddSourceLink } from "~/ui/add-source-link";
import { DisplayScope } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { directionOf, formatDate, formatMoment } from "~/ui/format";
import { Money } from "~/ui/money";
import { MonthChart } from "~/ui/month-chart";
import { Percent } from "~/ui/percent";
import { RateChart } from "~/ui/rate-chart";
import { ScrollRow } from "~/ui/scroll-row";
import { Segmented } from "~/ui/segmented";
import { ShareBar } from "~/ui/share-bar";
import { ShareHistory } from "~/ui/share-history";
import { ShareLegend } from "~/ui/share-legend";
import { TagLabel } from "~/ui/tag-label";
import { toneClass } from "~/ui/tone";
import { type Column, Table } from "~/ui/table";
import { ValueChart } from "~/ui/value-chart";
import { AccountFilter } from "./-filter/account-filter";
import { CustomRange } from "./-overview/custom-range";
import { ranges } from "./-overview/ranges";

const DEFAULT_RANGE = "ytd";
/** 走势图显示资产还是业绩。 */
const viewSchema = z.enum(["value", "returns"]);

const loadOverview = createServerFn({ method: "GET" })
  .validator(z.object({ range: overviewRange, ...filterInput }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const overview = await getOverview(getDb(), getProvider, { ...settings, ...data });
    return { settings, now: new Date().toISOString(), overview: present(overview, settings) };
  });

export const Route = createFileRoute("/")({
  validateSearch: z.object({
    range: overviewRange.optional().catch(undefined),
    view: viewSchema.optional().catch(undefined),
    ...filterSearch,
  }),
  loaderDeps: ({ search }) => ({
    range: search.range ?? DEFAULT_RANGE,
    ...keepFilter(search),
  }),
  loader: ({ deps }) => loadOverview({ data: deps }),
  component: OverviewPage,
});

/** “3 月收益”会被当成三月份的，所以写成“近 3 个月”。 */
const rangeNames: Record<Range, string> = {
  "1w": "近 1 周",
  "1m": "近 1 个月",
  "3m": "近 3 个月",
  ytd: "今年",
  "1y": "近 1 年",
  all: "全部时间",
};

function nameOf(range: OverviewRange) {
  if (typeof range === "number") return `${range} 年`;
  return isPreset(range) ? rangeNames[range] : "所选时间";
}

/** 业绩图上默认和谁比较，其余的点图例显示。 */
const DEFAULT_LINES: readonly string[] = ["SPX", "IXIC"];

const views = [
  { value: "value", label: "资产与本金" },
  { value: "returns", label: "业绩" },
] as const;

type View = z.infer<typeof viewSchema>;
type Loaded = Awaited<ReturnType<typeof loadOverview>>;
type Overview = Extract<Loaded["overview"], { state: "ready" }>;

function OverviewPage() {
  const data = Route.useLoaderData();
  const ready = () => {
    const { overview } = data();
    return overview.state === "ready" && overview;
  };
  const connected = () => {
    const { overview } = data();
    return overview.state === "empty" && overview.connected;
  };
  return (
    <DisplayScope settings={data().settings}>
      <AccountFilter options={data().overview.filter} />
      <Show
        when={ready()}
        fallback={
          <Show
            when={connected()}
            fallback={
              <EmptyPage
                title="总览"
                message={
                  data().overview.filter.isActive
                    ? "选中的标签下还没有账户，可以在数据源页选择。"
                    : "添加数据源后，这里会显示总资产、收益和走势。"
                }
                action={<AddSourceLink />}
              />
            }
          >
            <EmptyPage
              title="总览"
              message="数据源里还没有能算出金额的资产。刚添加的资产要等几分钟才有价格。"
              action={
                <Link to="/holdings" class="text-accent hover:underline">
                  查看持仓
                </Link>
              }
            />
          </Show>
        }
      >
        {(overview) => <Content overview={overview()} now={data().now} />}
      </Show>
    </DisplayScope>
  );
}

function Content(props: { overview: Overview; now: string }) {
  const performance = () => props.overview.performance;
  return (
    <>
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 class="font-medium text-muted">总资产</h1>
          <p class="mt-0.5 mb-1 text-total leading-[1.15] font-semibold tracking-[-0.03em]">
            <Money value={props.overview.total.value} cents="small" />
          </p>
          <Today total={props.overview.total} />
          <Invested invested={props.overview.invested} />
        </div>
        <Freshness
          freshness={props.overview.freshness}
          behind={props.overview.behind}
          now={props.now}
        />
      </div>
      <Trend performance={performance()} available={props.overview.available} />
      <Monthly monthly={props.overview.monthly} />
      <div class="mt-8 grid gap-8 sm:grid-cols-2">
        <Distribution groups={props.overview.groups} allocation={props.overview.allocation} />
        <Gains movers={props.overview.movers} attribution={props.overview.attribution} />
      </div>
      <Show when={props.overview.invested.tags.length > 0}>
        <TagReturns tags={props.overview.invested.tags} />
      </Show>
    </>
  );
}

function Today(props: { total: Overview["total"] }) {
  return (
    <p class={toneClass[directionOf(props.total.dayGain, 0)]}>
      今日 <Money value={props.total.dayGain} signed />
      <Show when={props.total.dayRate}>
        {(rate) => (
          <>
            （<Percent value={rate()} signed />）
          </>
        )}
      </Show>
    </p>
  );
}

type Returns = Pick<Overview["invested"], "invested" | "existing" | "gain" | "rate">;

const listNames = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join("、")}等 ${names.length} 个账户` : names.join("、");

/** 当初投了多少，到现在一共赚了多少。 */
function Invested(props: { invested: Overview["invested"] }) {
  return (
    <>
      <p class="mt-1">
        投入 <Money value={props.invested.invested} />
        <Show when={props.invested.existing !== "0"}>
          ，接入时已有 <Money value={props.invested.existing} />
        </Show>
        ，总收益 <Money value={props.invested.gain} signed colored />
      </p>
      <Show when={props.invested.uncovered.length > 0}>
        <p class="text-caption text-muted">
          {listNames(props.invested.uncovered)}还没有录入以前的投入，总收益从接入时算起。{" "}
          <Link to="/cash-flows" class="text-accent hover:underline">
            去录入
          </Link>
        </p>
      </Show>
      <Show when={props.invested.shared.length > 0}>
        <p class="text-caption text-muted">
          {listNames(props.invested.shared)}
          以前的投入是和其他账户一起录的，分不出各有多少，所以没有计入，总收益从接入时算起。
        </p>
      </Show>
    </>
  );
}

type TagReturn = Overview["invested"]["tags"][number];

const tagColumns: Column<TagReturn>[] = [
  {
    header: "标签",
    cell: (row) => (
      <span style={{ "padding-left": `${row().depth * 1.25}rem` }}>
        <Link to="/" search={{ tag: row().id }} class="text-accent hover:underline">
          <TagLabel name={row().label} icon={row().icon} color={row().color} />
        </Link>
      </span>
    ),
  },
  { header: "资产", numeric: true, cell: (row) => <Money value={row().value} /> },
  { header: "投入", numeric: true, hideNarrow: true, cell: (row) => <Base returns={row()} /> },
  {
    header: "总收益",
    numeric: true,
    cell: (row) => <Money value={row().gain} signed colored />,
  },
  {
    // 和卡片里按平均本金算的收益率不同，所以不叫收益率。
    header: "占投入",
    numeric: true,
    cell: (row) => (
      <Show when={row().rate} fallback={<span class="text-muted">—</span>}>
        {(rate) => <Percent value={rate()} signed colored />}
      </Show>
    ),
  },
];

function Base(props: { returns: Returns }) {
  return (
    <>
      <Money value={props.returns.invested} />
      <Show when={props.returns.existing !== "0"}>
        <span class="block text-caption text-muted">
          接入时已有 <Money value={props.returns.existing} />
        </span>
      </Show>
    </>
  );
}

function TagReturns(props: { tags: TagReturn[] }) {
  return (
    <section class="mt-8">
      <h2 class="text-title font-semibold">按标签</h2>
      <p class="text-caption text-muted">
        上级包含下级的账户。一个账户可以有几个标签，所以相加可能超过总数。
      </p>
      <div class="mt-2">
        <Table
          label="各标签的投入和收益"
          columns={tagColumns}
          rows={props.tags}
          rowKey={(row) => String(row.id)}
        />
      </div>
    </section>
  );
}

/** “3 分钟前更新”“今天 07:30 更新”，数字后面空一格。 */
const updatedText = (moment: string) => `${moment}${/\d$/.test(moment) ? " " : ""}更新`;

function Freshness(props: {
  freshness: Overview["freshness"];
  behind: string | null;
  now: string;
}) {
  const stale = () => props.freshness.stale;
  /** 一直取不到的价格和汇率。偶尔失败会自动重试，不提醒。 */
  const stuck = () => {
    const { stuckPrices, stuckRates } = props.freshness;
    const parts = [stuckPrices > 0 && `${stuckPrices} 个资产的价格`, stuckRates && "汇率"];
    const what = parts.filter(Boolean).join("和");
    return what && `${what}很久没有更新`;
  };
  return (
    <div class="text-right text-caption text-muted">
      <Show when={props.freshness.updatedAt}>
        {(updatedAt) => <p>{updatedText(formatMoment(updatedAt(), props.now))}</p>}
      </Show>
      <Show when={props.behind}>{(behind) => <p>金额截至 {formatDate(behind())}</p>}</Show>
      <Show when={stale()[0]}>
        {(first) => (
          <p>
            <Link to="/sources" class="text-accent hover:underline">
              {stale().length === 1
                ? `${first().name} ${first().problem}`
                : `${stale().length} 个数据源需要处理`}
            </Link>
          </p>
        )}
      </Show>
      <Show when={stuck()}>
        {(message) => (
          <p>
            <Link to="/settings/jobs" class="text-accent hover:underline">
              {message()}
            </Link>
          </p>
        )}
      </Show>
    </div>
  );
}

/** 所选时间范围的收益和几种收益率。title 是第一格的名称，例如“今年收益”。 */
function Figures(props: { performance: Overview["performance"]; title: string }) {
  const rates = () => [
    { label: "收益率", value: props.performance.moneyWeighted.rate },
    { label: "年化", value: props.performance.moneyWeighted.annualRate },
    { label: "TWR", value: props.performance.rate },
  ];
  return (
    // 格子之间露出底色，就是分隔线，手机上两行两列也一样。
    <dl class="mt-4 mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
      <Figure label={props.title}>
        <Money value={props.performance.gain} signed colored />
      </Figure>
      <For each={rates()} keyed={(item) => item.label}>
        {(item) => (
          <Figure label={item().label}>
            <Show when={item().value} fallback={<span class="text-muted">—</span>}>
              {(value) => <Percent value={value()} signed colored />}
            </Show>
          </Figure>
        )}
      </For>
    </dl>
  );
}

/** 卡片里的一格，上面是名称，下面是数字。 */
function Figure(props: { label: string; children: JSX.Element }) {
  return (
    <div class="bg-subtle px-4 py-3 sm:px-5 sm:py-4">
      <dt class="text-caption text-muted">{props.label}</dt>
      <dd class="mt-1 text-xl leading-tight font-semibold tracking-[-0.02em] sm:text-2xl">
        {props.children}
      </dd>
    </div>
  );
}

/** 选中的时间范围。点击后立刻切换，不等新数据。 */
function useRange() {
  const search = useRouterState({ select: (state) => state.location.search });
  const range = () => overviewRange.catch(DEFAULT_RANGE).parse(search().range);
  return { search, range };
}

/** 时间范围，以及跟着它变化的收益和走势图。图可以切换成资产与本金，或者业绩。 */
function Trend(props: { performance: Overview["performance"]; available: Overview["available"] }) {
  const navigate = useNavigate();
  const { search, range } = useRange();
  const preset = () => {
    const selected = range();
    return isPreset(selected) ? selected : null;
  };
  const label = () => {
    const selected = range();
    return ranges.find(({ value }) => value === selected)?.label ?? nameOf(selected);
  };
  const view = () => viewSchema.catch("value").parse(search().view);
  const change = (next: { range?: OverviewRange; view?: View }) =>
    navigate({ to: "/", search: { ...search(), ...next }, resetScroll: false });
  // 放在这里，切换图表后仍然保留。
  const [shown, setShown] = createSignal(DEFAULT_LINES);
  const incompleteBefore = () => props.performance.incompleteBefore ?? undefined;
  return (
    <section aria-label="走势" class="mt-6 border-t border-line pt-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="图表内容"
          options={views}
          value={view()}
          onChange={(value) => change({ view: value })}
          stretch
        />
        <div class="flex min-w-0 items-center gap-2 max-sm:w-full">
          <ScrollRow selected="[data-checked]" watch={range()} class="max-sm:flex-1">
            <Segmented
              label="时间范围"
              options={ranges}
              value={preset()}
              onChange={(value) => change({ range: value })}
              scroll
            />
          </ScrollRow>
          <CustomRange
            range={range()}
            available={props.available}
            points={props.performance.points}
            onChange={(value) => change({ range: value })}
          />
        </div>
      </div>
      <Figures
        performance={props.performance}
        title={range() === "all" ? "累计收益" : `${nameOf(range())}收益`}
      />
      <div>
        <Show
          when={view() === "returns"}
          fallback={
            <ValueChart
              points={props.performance.points}
              label={`${label()}资产与本金走势`}
              incompleteBefore={incompleteBefore()}
            />
          }
        >
          <RateChart
            points={props.performance.points}
            others={props.performance.benchmarks}
            maxDrawdown={props.performance.maxDrawdown}
            shown={shown()}
            onShownChange={setShown}
            label={`${label()}收益率对比`}
            incompleteBefore={incompleteBefore()}
          />
          <p class="mt-2 text-caption text-muted">
            指数和比特币按价格计算，不含股息和汇率变化。
            <Show when={props.performance.benchmarks.length === 0}>
              指数行情还没有取到，稍后再来看。
            </Show>
          </p>
        </Show>
      </div>
    </section>
  );
}

function Monthly(props: { monthly: Overview["monthly"] }) {
  return (
    <section class="mt-8">
      <h2 class="text-title font-semibold">
        月度收益<span class="ml-2 text-control font-normal text-muted">最近 24 个月</span>
      </h2>
      <div class="mt-3">
        <MonthChart
          months={props.monthly.months}
          compared={props.monthly.compared}
          label="最近 24 个月的月度收益"
        />
      </div>
    </section>
  );
}

const dimensions = [
  { value: "category", label: "类别" },
  { value: "account", label: "平台" },
  { value: "currency", label: "币种" },
  { value: "asset", label: "资产" },
] as const;

const moments = [
  { value: "now", label: "现在" },
  { value: "history", label: "历史" },
] as const;

/** 归到哪一组不明显时，在下面说明。 */
const notes: Partial<Record<keyof Overview["groups"], string>> = {
  currency: "股票和基金按计价货币算，稳定币算美元。",
  asset: "几个账户和 DeFi 仓位里的同一资产算在一起，借来的要减掉。",
};

/** 现在的分布，或者所选时间范围里占比的变化。 */
function Distribution(props: { groups: Overview["groups"]; allocation: Overview["allocation"] }) {
  const [moment, setMoment] = createSignal<"now" | "history">("now");
  const [dimension, setDimension] = createSignal<keyof Overview["groups"]>("category");
  const { range } = useRange();
  const items = () => props.groups[dimension()];
  const dimensionName = () => dimensions.find(({ value }) => value === dimension())!.label;
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-title font-semibold">资产分布</h2>
        <div class="flex gap-2">
          <Segmented label="时间" options={moments} value={moment()} onChange={setMoment} />
          <Segmented
            label="分布维度"
            options={dimensions}
            value={dimension()}
            onChange={setDimension}
          />
        </div>
      </div>
      <Show
        when={moment() === "history"}
        fallback={
          <>
            <div class="mt-4 mb-3">
              <ShareBar items={items()} />
            </div>
            <ShareLegend items={items()} />
            <Show when={notes[dimension()]}>
              {(note) => <p class="mt-2 text-caption text-muted">{note()}</p>}
            </Show>
          </>
        }
      >
        <div class="mt-4">
          <ShareHistory
            days={props.allocation.days}
            series={props.allocation[dimension()]}
            label={`${nameOf(range())}${dimensionName()}占比变化`}
          />
        </div>
      </Show>
    </section>
  );
}

/** 收益来自哪些资产，可以看今天的，或者所选时间范围的。 */
function Gains(props: { movers: Overview["movers"]; attribution: Overview["attribution"] }) {
  const [period, setPeriod] = createSignal<"today" | "range">("today");
  const { range } = useRange();
  const periods = () =>
    [
      { value: "today", label: "今日" },
      { value: "range", label: nameOf(range()) },
    ] as const;
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-title font-semibold">收益贡献</h2>
        <Segmented label="时间" options={periods()} value={period()} onChange={setPeriod} />
      </div>
      <Show when={period() === "range"} fallback={<Movers movers={props.movers} />}>
        <Attribution attribution={props.attribution} />
      </Show>
    </section>
  );
}

function Movers(props: { movers: Overview["movers"] }) {
  return (
    <Show when={props.movers.length > 0} fallback={<p class="mt-3 text-muted">今天还没有涨跌。</p>}>
      <ul class="mt-3">
        <For each={props.movers} keyed={false}>
          {(mover) => (
            <li class="grid grid-cols-[1fr_auto_64px] gap-3 border-b border-line py-1.75 last:border-0">
              <span>{mover().name}</span>
              <Money value={mover().dayGain} signed colored />
              <span class="text-right">
                <Show when={mover().dayRate}>
                  {(rate) => <Percent value={rate()} signed colored />}
                </Show>
              </span>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

/** 赚得最多和亏得最多的资产。加上最后几行，合计就是卡片里的收益。 */
function Attribution(props: { attribution: Overview["attribution"] }) {
  const items = () => [...props.attribution.gainers, ...props.attribution.losers.toReversed()];
  const largest = () => Math.max(...items().map(({ gain }) => Math.abs(Number(gain))));
  return (
    <Show when={items().length > 0} fallback={<p class="mt-3 text-muted">这段时间还没有涨跌。</p>}>
      <ul class="mt-3">
        <For each={items()} keyed={false}>
          {(item) => (
            <li class="grid grid-cols-[1fr_auto_64px] items-center gap-3 border-b border-line py-1.75">
              <span>{item().name}</span>
              <Money value={item().gain} signed colored />
              <span aria-hidden="true" class="h-2 overflow-hidden rounded-xs bg-subtle">
                <span
                  class={[
                    "block h-full min-w-0.5 rounded-xs",
                    directionOf(item().gain, 8) === "loss" ? "bg-loss" : "bg-gain",
                  ]}
                  style={{ width: `${(Math.abs(Number(item().gain)) / largest()) * 100}%` }}
                />
              </span>
            </li>
          )}
        </For>
        <Show when={props.attribution.others.count > 0}>
          <Remainder
            label={`其余 ${props.attribution.others.count} 项`}
            gain={props.attribution.others.gain}
          />
        </Show>
        <For each={props.attribution.unassigned} keyed={(part) => part.label}>
          {(part) => (
            <Show when={directionOf(part().gain, 0) !== "flat"}>
              <Remainder label={part().label} gain={part().gain} />
            </Show>
          )}
        </For>
      </ul>
    </Show>
  );
}

function Remainder(props: { label: string; gain: string }) {
  return (
    <li class="grid grid-cols-[1fr_auto_64px] gap-3 border-b border-line py-1.75 text-muted last:border-0">
      <span>{props.label}</span>
      <Money value={props.gain} signed />
      <span />
    </li>
  );
}
