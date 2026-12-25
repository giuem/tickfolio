import { Link, createFileRoute, useNavigate, useRouterState } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay } from "~/server/display";
import { getOverview } from "~/server/portfolio/overview";
import { present } from "~/server/portfolio/present";
import { RANGES } from "~/server/portfolio/ranges";
import { getProvider } from "~/server/providers/registry";
import { AddSourceLink } from "~/ui/add-source-link";
import { DisplayScope } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { Equation } from "~/ui/equation";
import { directionOf, formatDate, formatMoment } from "~/ui/format";
import { Money } from "~/ui/money";
import { Percent } from "~/ui/percent";
import { RateChart } from "~/ui/rate-chart";
import { Segmented } from "~/ui/segmented";
import { ShareBar } from "~/ui/share-bar";
import { ShareLegend } from "~/ui/share-legend";
import { TagLabel } from "~/ui/tag-label";
import { toneClass } from "~/ui/tone";
import { type Column, Table } from "~/ui/table";
import { ValueChart } from "~/ui/value-chart";
import { TagFilter } from "./-tags/tag-filter";
import { tagSchema } from "./-tags/tag-schema";

const rangeSchema = z.enum(RANGES);
const DEFAULT_RANGE = "ytd";

const loadOverview = createServerFn({ method: "GET" })
  .validator(z.object({ range: rangeSchema, tag: tagSchema }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const overview = await getOverview(getDb(), getProvider, { ...settings, ...data });
    return { settings, now: new Date().toISOString(), overview: present(overview, settings) };
  });

export const Route = createFileRoute("/")({
  validateSearch: z.object({
    range: rangeSchema.optional().catch(undefined),
    tag: tagSchema.catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ range: search.range ?? DEFAULT_RANGE, tag: search.tag }),
  loader: ({ deps }) => loadOverview({ data: deps }),
  component: OverviewPage,
});

const ranges = [
  { value: "1w", label: "1 周" },
  { value: "1m", label: "1 月" },
  { value: "3m", label: "3 月" },
  { value: "ytd", label: "今年" },
  { value: "1y", label: "1 年" },
  { value: "all", label: "全部" },
] as const;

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
      <TagFilter filter={data().overview.filter} />
      <Show
        when={ready()}
        fallback={
          <Show
            when={connected()}
            fallback={
              <EmptyPage
                title="总览"
                message={
                  data().overview.filter.tag
                    ? "这个标签下还没有账户，可以在数据源页选择。"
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
      <Equation
        terms={[
          { label: "期初资产", value: performance().opening },
          { label: "净投入", value: performance().netFlow },
          // 接入新账户时，里面已有的资产不是新投入的钱。
          ...(directionOf(performance().existing, 0) === "flat"
            ? []
            : [{ label: "新接入的资产", value: performance().existing }]),
          {
            label: "收益",
            value: performance().gain,
            detail: <Percent value={performance().rate} signed colored />,
            colored: true,
          },
        ]}
        result={{ label: "当前资产", value: performance().closing }}
      />
      <Trend performance={performance()} />
      <RateComparison performance={performance()} />
      <div class="mt-8 grid gap-8 sm:grid-cols-2">
        <Distribution groups={props.overview.groups} />
        <Movers movers={props.overview.movers} />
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
        <Show when={props.invested.rate}>
          {(rate) => (
            <>
              （<Percent value={rate()} signed colored />）
            </>
          )}
        </Show>
      </p>
      <Show when={props.invested.uncovered.length > 0}>
        <p class="text-caption text-muted">
          {listNames(props.invested.uncovered)}还没有录入以前的投入，总收益从接入时算起。{" "}
          <Link to="/cash-flows" class="text-accent hover:underline">
            去录入
          </Link>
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
    header: "收益率",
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

/** 选中的时间范围。点击后立刻切换，不等新数据。 */
function useRange() {
  const search = useRouterState({ select: (state) => state.location.search });
  const range = () => rangeSchema.catch(DEFAULT_RANGE).parse(search().range);
  const label = () => ranges.find((option) => option.value === range())!.label;
  return { search, range, label };
}

function Trend(props: { performance: Overview["performance"] }) {
  const navigate = useNavigate();
  const { search, range, label } = useRange();
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-title font-semibold">资产与本金</h2>
        <Segmented
          label="时间范围"
          options={ranges}
          value={range()}
          onChange={(value) =>
            navigate({ to: "/", search: { ...search(), range: value }, resetScroll: false })
          }
          stretch
        />
      </div>
      <div class="mt-4">
        <ValueChart
          points={props.performance.points}
          label={`${label()}资产与本金走势`}
          incompleteBefore={props.performance.incompleteBefore ?? undefined}
        />
      </div>
    </section>
  );
}

/** 收益率和指数对比，时间范围和上面的走势图一致。 */
function RateComparison(props: { performance: Overview["performance"] }) {
  const { label } = useRange();
  return (
    <section class="mt-8">
      <h2 class="text-title font-semibold">
        收益率对比<span class="ml-2 text-control font-normal text-muted">{label()}</span>
      </h2>
      <p class="text-caption text-muted">
        时间加权收益率（TWR），不受出入金影响。指数按点位计算，不含股息和汇率变化。
        <Show when={props.performance.benchmarks.length === 0}>
          指数行情还没有取到，稍后再来看。
        </Show>
      </p>
      <div class="mt-3">
        <RateChart
          points={props.performance.points}
          others={props.performance.benchmarks}
          label={`${label()}收益率对比`}
          incompleteBefore={props.performance.incompleteBefore ?? undefined}
        />
      </div>
    </section>
  );
}

const dimensions = [
  { value: "category", label: "类别" },
  { value: "account", label: "平台" },
] as const;

function Distribution(props: { groups: Overview["groups"] }) {
  const [dimension, setDimension] = createSignal<keyof Overview["groups"]>("category");
  const items = () => props.groups[dimension()];
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-title font-semibold">资产分布</h2>
        <Segmented
          label="分布维度"
          options={dimensions}
          value={dimension()}
          onChange={setDimension}
        />
      </div>
      <div class="mt-4 mb-3">
        <ShareBar items={items()} />
      </div>
      <ShareLegend items={items()} />
    </section>
  );
}

function Movers(props: { movers: Overview["movers"] }) {
  return (
    <section>
      <h2 class="flex min-h-7.75 items-center text-title font-semibold">今日涨跌</h2>
      <Show
        when={props.movers.length > 0}
        fallback={<p class="mt-3 text-muted">今天还没有涨跌。</p>}
      >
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
    </section>
  );
}
