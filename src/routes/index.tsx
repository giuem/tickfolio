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
import { Segmented } from "~/ui/segmented";
import { ShareBar } from "~/ui/share-bar";
import { ShareLegend } from "~/ui/share-legend";
import { toneClass } from "~/ui/tone";
import { ValueChart } from "~/ui/value-chart";

const rangeSchema = z.enum(RANGES);
const DEFAULT_RANGE = "ytd";

const loadOverview = createServerFn({ method: "GET" })
  .validator(z.object({ range: rangeSchema }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const overview = await getOverview(getDb(), getProvider, { ...settings, ...data });
    return { settings, now: new Date().toISOString(), overview: present(overview, settings) };
  });

export const Route = createFileRoute("/")({
  validateSearch: z.object({ range: rangeSchema.optional().catch(undefined) }),
  loaderDeps: ({ search }) => ({ range: search.range ?? DEFAULT_RANGE }),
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
      <Show
        when={ready()}
        fallback={
          <Show
            when={connected()}
            fallback={
              <EmptyPage
                title="总览"
                message="添加数据源后，这里会显示总资产、收益和走势。"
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
          { label: "净入金", value: performance().netFlow },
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
      <div class="mt-8 grid gap-8 sm:grid-cols-2">
        <Distribution groups={props.overview.groups} />
        <Movers movers={props.overview.movers} />
      </div>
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

/** “3 分钟前更新”“今天 07:30 更新”，数字后面空一格。 */
const updatedText = (moment: string) => `${moment}${/\d$/.test(moment) ? " " : ""}更新`;

function Freshness(props: {
  freshness: Overview["freshness"];
  behind: string | null;
  now: string;
}) {
  const stale = () => props.freshness.stale;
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
    </div>
  );
}

function Trend(props: { performance: Overview["performance"] }) {
  const navigate = useNavigate();
  // 点击后立刻切换选中项，不等新数据。
  const search = useRouterState({ select: (state) => state.location.search });
  const range = () => rangeSchema.catch(DEFAULT_RANGE).parse(search().range);
  const label = () => ranges.find((option) => option.value === range())!.label;
  return (
    <section>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-title font-semibold">资产与本金</h2>
        <Segmented
          label="时间范围"
          options={ranges}
          value={range()}
          onChange={(value) => navigate({ to: "/", search: { range: value }, resetScroll: false })}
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
