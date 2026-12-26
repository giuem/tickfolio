import { Link, createFileRoute, notFound, useNavigate } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import type { JSX } from "@solidjs/web";
import { Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay } from "~/server/display";
import { getInstrument, withoutInstrumentQuantities } from "~/server/portfolio/instrument";
import { present } from "~/server/portfolio/present";
import { RANGES } from "~/server/portfolio/ranges";
import { readConsistently } from "~/server/portfolio/read";
import { resolveFilter } from "~/server/portfolio/scope";
import { filterInput, filterSearch, keepFilter } from "~/ui/account-filter";
import { DisplayScope, useDisplay } from "~/ui/display";
import { formatAxis, formatDate, formatMoney, formatRounded } from "~/ui/format";
import { LineChart } from "~/ui/line-chart";
import { Money } from "~/ui/money";
import { Pagination } from "~/ui/pagination";
import { Percent } from "~/ui/percent";
import { Quantity } from "~/ui/quantity";
import { Segmented } from "~/ui/segmented";
import { type Column, Table } from "~/ui/table";
import { AccountFilter } from "./-filter/account-filter";
import { ranges } from "./-overview/ranges";

const rangeSchema = z.enum(RANGES);
const DEFAULT_RANGE = "1y";

const loadInstrument = createServerFn({ method: "GET" })
  .validator(z.object({ id: z.number().int().positive(), range: rangeSchema, ...filterInput }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const { filter, detail } = await readConsistently(getDb(), async (tx) => {
      const { filter, scope } = await resolveFilter(tx, data);
      return {
        filter,
        detail: await getInstrument(tx, settings.currency, data, scope),
      };
    });
    if (!detail) return undefined;
    const visible = settings.hidden ? withoutInstrumentQuantities(detail) : detail;
    return { settings, filter, detail: present(visible, settings) };
  });

export const Route = createFileRoute("/holdings/$instrumentId")({
  validateSearch: z.object({
    range: rangeSchema.optional().catch(undefined),
    ...filterSearch,
  }),
  loaderDeps: ({ search }) => ({
    range: search.range ?? DEFAULT_RANGE,
    ...keepFilter(search),
  }),
  loader: async ({ params, deps }) => {
    const id = Number(params.instrumentId);
    const loaded =
      Number.isSafeInteger(id) && id > 0
        ? await loadInstrument({ data: { id, ...deps } })
        : undefined;
    if (!loaded) throw notFound();
    return loaded;
  },
  component: InstrumentPage,
});

type Detail = NonNullable<Awaited<ReturnType<typeof loadInstrument>>>["detail"];
type Place = Detail["places"][number];
type Change = Detail["changes"][number];

function InstrumentPage() {
  const data = Route.useLoaderData();
  return (
    <DisplayScope settings={data().settings}>
      <AccountFilter options={data().filter} />
      <Content detail={data().detail} />
    </DisplayScope>
  );
}

function Content(props: { detail: Detail }) {
  const search = Route.useSearch();
  return (
    <>
      <Link
        to="/holdings"
        search={keepFilter(search())}
        class="text-control text-accent hover:underline"
      >
        ← 持仓
      </Link>
      <h1 class="mt-1 text-title font-semibold">
        {props.detail.name}
        <span class="ml-2 text-control font-normal text-muted">
          {props.detail.symbol} {props.detail.category}
        </span>
      </h1>
      <Figures detail={props.detail} />
      <Trend detail={props.detail} />
      <Show when={props.detail.places.length > 0}>
        <section class="mt-8">
          <h2 class="text-title font-semibold">在哪些账户</h2>
          <div class="mt-2">
            <Table
              label="各账户的持仓"
              columns={placeColumns}
              rows={props.detail.places}
              rowKey={(row) => row.key}
            />
          </div>
        </section>
      </Show>
      <Changes changes={props.detail.changes} />
    </>
  );
}

function Figures(props: { detail: Detail }) {
  return (
    <>
      <dl class="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-4">
        <Figure
          label="金额"
          detail={
            <>
              占 <Percent value={props.detail.share} digits={1} />
            </>
          }
        >
          <Money value={props.detail.value} />
        </Figure>
        <Figure
          label="数量"
          detail={
            <Show when={props.detail.price}>
              {(price) => (
                <>
                  × {formatRounded(price().value)} {price().currency}
                </>
              )}
            </Show>
          }
        >
          <Quantity value={props.detail.quantity} />
        </Figure>
        <Figure
          label="今日"
          detail={
            <Show when={props.detail.dayRate}>
              {(rate) => <Percent value={rate()} signed colored />}
            </Show>
          }
        >
          <Money value={props.detail.dayGain} signed colored />
        </Figure>
        <Figure
          label="累计收益"
          detail={
            <Show when={props.detail.dividends !== "0"}>
              另有分红 <Money value={props.detail.dividends} />
            </Show>
          }
        >
          <Money value={props.detail.gain} signed colored />
        </Figure>
      </dl>
      <Show when={props.detail.unrealized}>
        {(unrealized) => (
          <p class="mt-3">
            成本价 {formatRounded(unrealized().unitCost.value)} {unrealized().unitCost.currency}
            ，未实现盈亏 <Money value={unrealized().gain} signed colored />
            <Show when={unrealized().rate}>
              {(rate) => (
                <>
                  （<Percent value={rate()} signed colored />）
                </>
              )}
            </Show>
            <span class="text-caption text-muted"> 按平台给出的成本计算</span>
          </p>
        )}
      </Show>
      <p class="mt-2 text-caption text-muted">
        累计收益从 {formatDate(props.detail.since)}
        算起，按每天的收盘价计算，不含分红，也不含买卖当天的价差。
      </p>
    </>
  );
}

function Figure(props: { label: string; detail: JSX.Element; children: JSX.Element }) {
  return (
    <div class="bg-subtle px-4 py-3 sm:px-5 sm:py-4">
      <dt class="text-caption text-muted">{props.label}</dt>
      <dd class="mt-1 text-xl leading-tight font-semibold tracking-[-0.02em]">{props.children}</dd>
      <dd class="mt-1 min-h-4.5 text-caption text-muted">{props.detail}</dd>
    </div>
  );
}

const views = [
  { value: "price", label: "价格" },
  { value: "value", label: "持仓金额" },
] as const;

function Trend(props: { detail: Detail }) {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const display = useDisplay();
  const range = () => search().range ?? DEFAULT_RANGE;
  const rangeLabel = () => ranges.find(({ value }) => value === range())!.label;
  const [chosen, setView] = createSignal<"price" | "value">("price");
  /** 现金和没有行情的资产只有金额。 */
  const hasPrices = () => props.detail.prices.length > 0;
  const view = () => (hasPrices() ? chosen() : "value");
  const money = (value: string) =>
    formatMoney(value, { currency: display.currency(), hidden: display.hidden() });
  return (
    <section aria-label="走势" class="mt-6 border-t border-line pt-5">
      <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Show when={hasPrices()} fallback={<h2 class="text-title font-semibold">持仓金额</h2>}>
          <Segmented label="图表内容" options={views} value={view()} onChange={setView} />
        </Show>
        <Segmented
          label="时间范围"
          options={ranges}
          value={range()}
          onChange={(value) =>
            navigate({
              to: "/holdings/$instrumentId",
              params: { instrumentId: String(props.detail.id) },
              search: { ...search(), range: value },
              replace: true,
              resetScroll: false,
            })
          }
          stretch
        />
      </div>
      <Show
        when={view() === "price"}
        fallback={
          <LineChart
            points={props.detail.values}
            label={`${rangeLabel()}持仓金额走势`}
            axis={(ticks, span) => formatAxis(ticks, span, display.hidden())}
            spoken={money}
          >
            {(value) => <Money value={value()} />}
          </LineChart>
        }
      >
        <LineChart
          points={props.detail.prices.map(({ date, price }) => ({ date, value: price }))}
          markers={props.detail.changes.filter(({ isInitial }) => !isInitial)}
          label={`${rangeLabel()}价格走势`}
          axis={(ticks) =>
            ticks.map((tick) => formatRounded(tick.toSignificantDigits(4).toFixed()))
          }
          spoken={(value) => `${formatRounded(value)} ${props.detail.priceCurrency}`}
        >
          {(value) => (
            <>
              <span>
                {formatRounded(value())} {props.detail.priceCurrency}
              </span>
              <span class="text-muted">
                <span class="mr-1.5 inline-block size-2 rounded-full bg-accent" />
                增加
                <span class="mr-1.5 ml-3 inline-block size-2 rounded-full border-2 border-accent" />
                减少
              </span>
            </>
          )}
        </LineChart>
      </Show>
    </section>
  );
}

const placeColumns: Column<Place>[] = [
  {
    header: "账户",
    cell: (row) => (
      <>
        {row().accountName}
        <Show when={row().group}>
          {(name) => <span class="block text-caption text-muted">{name()}</span>}
        </Show>
      </>
    ),
  },
  { header: "数量", numeric: true, cell: (row) => <Quantity value={row().quantity} /> },
  {
    header: "金额",
    numeric: true,
    cell: (row) => <Money value={row().value} cents="normal" />,
  },
  {
    header: "累计收益",
    numeric: true,
    hideNarrow: true,
    cell: (row) => <Money value={row().gain} signed colored cents="normal" />,
  },
];

const changeColumns: Column<Change>[] = [
  { header: "日期", cell: (row) => <span class="whitespace-nowrap">{row().date}</span> },
  {
    header: "变化",
    cell: (row) => {
      const text = () => (row().isIncrease ? "增加" : "减少");
      return <span>{row().isInitial ? "接入时已有" : text()}</span>;
    },
  },
  { header: "数量", numeric: true, cell: (row) => <Quantity value={row().change} signed /> },
  { header: "变化后持有", numeric: true, cell: (row) => <Quantity value={row().quantity} /> },
];

const CHANGES_PER_PAGE = 10;

function Changes(props: { changes: Detail["changes"] }) {
  const [page, setPage] = createSignal(1);
  const pageCount = () => Math.max(1, Math.ceil(props.changes.length / CHANGES_PER_PAGE));
  // 换了标签后记录可能变少。
  const current = () => Math.min(page(), pageCount());
  return (
    <section class="mt-8">
      <h2 class="text-title font-semibold">数量变化</h2>
      <p class="text-caption text-muted">
        比较每天的持仓得到，不是成交记录。自己账户之间的转移，以及不到 1 美元的变化不列出来。
      </p>
      <Show when={props.changes.length > 0} fallback={<p class="mt-2 text-muted">还没有变化。</p>}>
        <div class="mt-2">
          <Table
            label="数量变化"
            columns={changeColumns}
            rows={props.changes.slice(
              (current() - 1) * CHANGES_PER_PAGE,
              current() * CHANGES_PER_PAGE,
            )}
            rowKey={(row) => row.date}
          />
        </div>
      </Show>
      <Show when={pageCount() > 1}>
        <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span class="text-caption text-muted">共 {props.changes.length} 条</span>
          <Pagination
            label="数量变化分页"
            page={current()}
            pageCount={pageCount()}
            onChange={setPage}
          />
        </div>
      </Show>
    </section>
  );
}
