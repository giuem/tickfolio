import { createFileRoute, useNavigate } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import { For, Show } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay } from "~/server/display";
import { getHoldings } from "~/server/portfolio/holdings";
import { present } from "~/server/portfolio/present";
import { readConsistently } from "~/server/portfolio/read";
import { AddSourceLink } from "~/ui/add-source-link";
import { DisplayScope } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { formatDate } from "~/ui/format";
import { Money } from "~/ui/money";
import { Percent } from "~/ui/percent";
import { Segmented } from "~/ui/segmented";
import { type Column, Table } from "~/ui/table";

const loadHoldings = createServerFn({ method: "GET" }).handler(async () => {
  const settings = currentDisplay();
  const holdings = await readConsistently(getDb(), (tx) => getHoldings(tx, settings.currency));
  return { settings, holdings: present(holdings, settings) };
});

const groupings = [
  { value: "category", label: "类别" },
  { value: "account", label: "平台" },
] as const;
type Grouping = (typeof groupings)[number]["value"];

export const Route = createFileRoute("/holdings")({
  validateSearch: z.object({
    by: z.enum(["category", "account"]).optional().catch(undefined),
  }),
  loader: () => loadHoldings(),
  component: HoldingsPage,
});

type Holdings = Awaited<ReturnType<typeof loadHoldings>>["holdings"];
type Asset = Holdings["assets"][number];

/** 不属于任何现有持仓的收益，例如已经清仓的资产。 */
interface Leftover {
  key: string;
  name: string;
  detail: string;
  dayGain: string;
  gain: string;
}

interface Group {
  key: string;
  label: string;
  /** “其他收益”没有金额和占比。 */
  value?: string;
  share?: string;
  dayGain: string;
  gain: string;
  rows: (Asset | Leftover)[];
}

const asAsset = (row: Asset | Leftover) => "legs" in row && row;
/** 没有价格的资产按零计入合计，但不能显示成 0。 */
const asPriced = (row: Asset | Leftover) => "legs" in row && row.note?.kind !== "missing" && row;

function HoldingsPage() {
  const data = Route.useLoaderData();
  return (
    <DisplayScope settings={data().settings}>
      <Show
        when={data().holdings.since || data().holdings.assets.length > 0}
        fallback={
          <EmptyPage
            title="持仓"
            message="添加数据源后，这里会列出所有资产。"
            action={<AddSourceLink />}
          />
        }
      >
        <Content holdings={data().holdings} />
      </Show>
    </DisplayScope>
  );
}

function Content(props: { holdings: Holdings }) {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const by = (): Grouping => search().by ?? "category";
  const columns = createColumns(by);
  const groups = (): Group[] => [
    ...props.holdings.groups[by()].map((group) => ({
      ...group,
      rows: props.holdings.assets.filter((asset) => asset[by()] === group.key),
    })),
    ...leftoverGroup(props.holdings.leftover),
  ];

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">
          持仓{" "}
          <span class="font-normal text-muted">
            {props.holdings.assets.length} 项，共 <Money value={props.holdings.total.value} />
          </span>
        </h1>
        <Segmented
          label="分组方式"
          options={groupings}
          value={by()}
          onChange={(value) =>
            navigate({ to: "/holdings", search: { by: value }, replace: true, resetScroll: false })
          }
        />
      </div>
      <Show when={props.holdings.since}>
        {(since) => (
          <p class="mt-1 text-caption text-muted">
            累计收益共 <Money value={props.holdings.total.gain} signed colored />
            ，从 {formatDate(since())}算起，和按成本价算的盈亏不同。
          </p>
        )}
      </Show>
      <div class="mt-4">
        <Table label="持仓" columns={columns} groups={groups()} rowKey={(row) => row.key} />
      </div>
    </>
  );
}

function leftoverGroup({ total, cleared, unassigned }: Holdings["leftover"]): Group[] {
  const { names } = cleared;
  const rows: Leftover[] = [
    {
      key: "cleared",
      name: "已清仓或转走的资产",
      detail:
        names.length > 3
          ? `${names.slice(0, 3).join("、")}等 ${names.length} 项`
          : names.join("、"),
      ...cleared,
    },
    {
      key: "unassigned",
      name: "分红、利息和手续费",
      detail: "还有改记为收益的入金",
      ...unassigned,
    },
  ].filter((row) => row.gain !== "0" || row.dayGain !== "0");
  return rows.length > 0 ? [{ key: "leftover", label: "其他收益", ...total, rows }] : [];
}

const Nothing = () => <span class="text-muted">—</span>;

const createColumns = (by: () => Grouping): Column<Asset | Leftover, Group>[] => [
  {
    header: "资产",
    cell: (row) => (
      <>
        {row().name}
        <span class="block text-caption text-muted">
          <Show when={asAsset(row())} fallback={(row() as Leftover).detail}>
            {(asset) => <Detail asset={asset()} by={by()} />}
          </Show>
        </span>
      </>
    ),
    group: (group) => group().label,
  },
  {
    header: "金额",
    numeric: true,
    cell: (row) => (
      <Show when={asPriced(row())} fallback={<Nothing />}>
        {(asset) => <Money value={asset().value} />}
      </Show>
    ),
    group: (group) => <Show when={group().value}>{(value) => <Money value={value()} />}</Show>,
  },
  {
    header: "占比",
    numeric: true,
    hideNarrow: true,
    cell: (row) => (
      <Show when={asPriced(row())} fallback={<Nothing />}>
        {(asset) => (
          <span class="text-muted">
            <Percent value={asset().share} digits={1} />
          </span>
        )}
      </Show>
    ),
    group: (group) => (
      <Show when={group().share}>{(share) => <Percent value={share()} digits={1} />}</Show>
    ),
  },
  {
    header: "今日",
    numeric: true,
    cell: (row) => (
      <Show when={asAsset(row())} fallback={<Money value={row().dayGain} signed colored />}>
        {(asset) => (
          <Show when={asset().dayRate} fallback={<Nothing />}>
            {(rate) => <Percent value={rate()} signed colored />}
          </Show>
        )}
      </Show>
    ),
    group: (group) => <Money value={group().dayGain} signed colored />,
  },
  {
    header: "累计收益",
    numeric: true,
    hideNarrow: true,
    cell: (row) => <Money value={row().gain} signed colored />,
    group: (group) => <Money value={group().gain} signed colored />,
  },
];

/** 名称下面的小字：代码、所在平台或类别，以及估值需要说明的地方。 */
function Detail(props: { asset: Asset; by: Grouping }) {
  const place = () => (props.by === "category" ? props.asset.accountName : props.asset.category);
  const note = () => {
    const { note } = props.asset;
    switch (note?.kind) {
      case "missing":
        return "没有价格";
      case "old":
        return `用的是 ${formatDate(note.day)}的价格`;
      case "amount_only":
        return "只填了金额";
      default:
        return undefined;
    }
  };
  return (
    <>
      <For each={props.asset.legs} keyed={false}>
        {(leg, index) => (
          <>
            {index > 0 && "，"}
            <Show when={leg().value} fallback={`${leg().symbol} 没有价格`}>
              {(value) => (
                <>
                  {value().startsWith("-") && "借 "}
                  {leg().symbol} <Money value={value().replace("-", "")} />
                </>
              )}
            </Show>
          </>
        )}
      </For>
      <Show when={props.asset.symbol}>{props.asset.symbol}</Show>
      <Show when={props.asset.symbol || props.asset.legs.length > 0}> · </Show>
      {place()}
      <Show when={note()}>
        {(text) => (
          <>
            {" · "}
            <span class={props.asset.note?.kind === "amount_only" ? "" : "text-warn"}>
              {text()}
            </span>
          </>
        )}
      </Show>
    </>
  );
}
