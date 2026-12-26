import { createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import type { JSX } from "@solidjs/web";
import { For, Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { currentDisplay, currentHideDust } from "~/server/display";
import { getHoldings, withoutQuantities } from "~/server/portfolio/holdings";
import type { UnassignedPart } from "~/server/portfolio/incomes";
import { present } from "~/server/portfolio/present";
import { readConsistently } from "~/server/portfolio/read";
import { resolveTag } from "~/server/portfolio/scope";
import { AddSourceLink } from "~/ui/add-source-link";
import { Checkbox } from "~/ui/checkbox";
import { DisplayScope, useDisplay } from "~/ui/display";
import { serializeHideDust } from "~/ui/display-cookie";
import { EmptyPage } from "~/ui/empty-page";
import { formatDate, formatRounded } from "~/ui/format";
import { Money } from "~/ui/money";
import { Percent } from "~/ui/percent";
import { Segmented } from "~/ui/segmented";
import { type Column, Table } from "~/ui/table";
import { TagFilter } from "./-tags/tag-filter";
import { tagSchema } from "./-tags/tag-schema";

const loadHoldings = createServerFn({ method: "GET" })
  .validator(z.object({ tag: tagSchema }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const { filter, holdings } = await readConsistently(getDb(), async (tx) => {
      const { tag, scope, tags } = await resolveTag(tx, data.tag);
      return {
        filter: { tag: tag?.id, tags },
        holdings: await getHoldings(tx, settings.currency, scope),
      };
    });
    const visible = settings.hidden ? withoutQuantities(holdings) : holdings;
    return { settings, filter, hideDust: currentHideDust(), holdings: present(visible, settings) };
  });

const groupings = [
  { value: "category", label: "类别" },
  { value: "account", label: "平台" },
] as const;
type Grouping = (typeof groupings)[number]["value"];

export const Route = createFileRoute("/holdings")({
  validateSearch: z.object({
    by: z.enum(["category", "account"]).optional().catch(undefined),
    tag: tagSchema.catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ tag: search.tag }),
  loader: ({ deps }) => loadHoldings({ data: deps }),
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
      <TagFilter filter={data().filter} />
      <Show
        when={data().holdings.since || data().holdings.assets.length > 0}
        fallback={
          <EmptyPage
            title="持仓"
            message={
              data().filter.tag
                ? "这个标签下的账户还没有资产。"
                : "添加数据源后，这里会列出所有资产。"
            }
            action={<AddSourceLink />}
          />
        }
      >
        <Content holdings={data().holdings} hideDust={data().hideDust} />
      </Show>
    </DisplayScope>
  );
}

function Content(props: { holdings: Holdings; hideDust: boolean }) {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const router = useRouter();
  const [hideDust, setHideDust] = createSignal(() => props.hideDust);
  const changeHideDust = (next: boolean) => {
    setHideDust(next);
    document.cookie = serializeHideDust(next);
    void router.invalidate();
  };
  const by = (): Grouping => search().by ?? "category";
  const columns = createColumns(by);
  const groups = (): Group[] => [
    ...props.holdings.groups[by()]
      .map((group) => ({
        ...group,
        rows: props.holdings.assets.filter(
          (asset) => asset[by()] === group.key && !(hideDust() && asset.isDust),
        ),
      }))
      .filter((group) => group.rows.length > 0),
    ...leftoverGroup(props.holdings.leftover),
  ];

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">
          持仓{" "}
          <span class="font-normal text-muted">
            {props.holdings.assets.length} 项，共{" "}
            <Money value={props.holdings.total.value} cents="normal" />
          </span>
        </h1>
        <Segmented
          label="分组方式"
          options={groupings}
          value={by()}
          onChange={(value) =>
            navigate({
              to: "/holdings",
              search: { ...search(), by: value },
              replace: true,
              resetScroll: false,
            })
          }
        />
      </div>
      <Show when={props.holdings.since}>
        {(since) => (
          <p class="mt-1 text-caption text-muted">
            累计收益共 <Money value={props.holdings.total.gain} signed colored cents="normal" />
            ，从 {formatDate(since())}算起，和按成本价算的盈亏不同。
          </p>
        )}
      </Show>
      <Show when={props.holdings.dust.count > 0}>
        <div class="mt-1 w-fit text-caption text-muted">
          <Checkbox
            checked={hideDust()}
            onChange={changeHideDust}
            label={
              <>
                隐藏不到 1 美元的资产（{props.holdings.dust.count} 项，共{" "}
                <Money value={props.holdings.dust.value} cents="normal" />
                ，仍计入合计）
              </>
            }
          />
        </div>
      </Show>
      <div class="mt-4">
        <Table label="持仓" columns={columns} groups={groups()} rowKey={(row) => row.key} />
      </div>
    </>
  );
}

const partDetails: Record<UnassignedPart, string> = {
  "分红（税后）": "扣掉预扣税以后",
  利息: "收到的减去付出的",
  手续费: "平台单独列出的费用",
  买卖价差和其他: "成交价和收盘价的差、换汇，以及平台没有列出的利息和费用",
};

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
    ...unassigned.map(({ label, ...gains }) => ({
      key: label,
      name: label,
      detail: partDetails[label],
      ...gains,
    })),
  ].filter((row) => row.gain !== "0" || row.dayGain !== "0");
  return rows.length > 0 ? [{ key: "leftover", label: "其他收益", ...total, rows }] : [];
}

const Nothing = () => <span class="text-muted">—</span>;

/** 隐藏时数量还没有从页面数据里去掉，所以这里也要判断。 */
function Quantity(props: { value: string | null }) {
  const display = useDisplay();
  return (
    <Show when={!display.hidden()} fallback="••••">
      <Show when={props.value} fallback={<Nothing />}>
        {(value) => formatRounded(value())}
      </Show>
    </Show>
  );
}

const priceText = ({ value, currency }: NonNullable<Asset["price"]>) =>
  `${formatRounded(value)} ${currency}`;

/** 写成一行的数量 × 单价。 */
function UnitLine(props: { unit: Pick<Asset, "quantity" | "price">; symbol?: string }) {
  return (
    <span class="block text-caption">
      <Quantity value={props.unit.quantity} /> {props.symbol}
      <Show when={props.unit.price}>
        {(price) => <span class="text-muted"> × {priceText(price())}</span>}
      </Show>
    </span>
  );
}

/** DeFi 仓位里每种代币一行，顺序和名称下面的一致。 */
function Units(props: { asset: Asset; children: JSX.Element }) {
  return (
    <Show when={props.asset.legs.length > 0} fallback={props.children}>
      <For each={props.asset.legs} keyed={false}>
        {(leg) => <UnitLine unit={leg()} symbol={leg().symbol} />}
      </For>
    </Show>
  );
}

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
        <Show when={asAsset(row())}>
          {(asset) => (
            // 放不下“数量 / 单价”这一列时，写在名称下面。
            <span class="block text-muted md:hidden">
              <Units asset={asset()}>
                <Show when={asset().note?.kind !== "amount_only"}>
                  <UnitLine unit={asset()} />
                </Show>
              </Units>
            </span>
          )}
        </Show>
      </>
    ),
    group: (group) => group().label,
  },
  {
    header: "数量 / 单价",
    numeric: true,
    hideNarrow: "medium",
    cell: (row) => (
      <Show when={asAsset(row())} fallback={<Nothing />}>
        {(asset) => (
          <Units asset={asset()}>
            <Quantity value={asset().quantity} />
            <Show when={asset().price}>
              {(price) => <span class="block text-caption text-muted">{priceText(price())}</span>}
            </Show>
          </Units>
        )}
      </Show>
    ),
  },
  {
    header: "金额",
    numeric: true,
    cell: (row) => (
      <Show when={asPriced(row())} fallback={<Nothing />}>
        {(asset) => <Money value={asset().value} cents="normal" />}
      </Show>
    ),
    group: (group) => (
      <Show when={group().value}>{(value) => <Money value={value()} cents="normal" />}</Show>
    ),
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
      <Show
        when={asAsset(row())}
        fallback={<Money value={row().dayGain} signed colored cents="normal" />}
      >
        {(asset) => (
          <Show when={asset().dayRate} fallback={<Nothing />}>
            {(rate) => <Percent value={rate()} signed colored />}
          </Show>
        )}
      </Show>
    ),
    group: (group) => <Money value={group().dayGain} signed colored cents="normal" />,
  },
  {
    header: "累计收益",
    numeric: true,
    hideNarrow: true,
    cell: (row) => <Money value={row().gain} signed colored cents="normal" />,
    group: (group) => <Money value={group().gain} signed colored cents="normal" />,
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
                  {leg().symbol} <Money value={value().replace("-", "")} cents="normal" />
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
