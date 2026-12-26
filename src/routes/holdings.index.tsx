import { Link, createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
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
import { DisplayScope } from "~/ui/display";
import { serializeHideDust } from "~/ui/display-cookie";
import { EmptyPage } from "~/ui/empty-page";
import { formatDate, formatRounded } from "~/ui/format";
import { Money } from "~/ui/money";
import { Percent } from "~/ui/percent";
import { Quantity } from "~/ui/quantity";
import { Segmented } from "~/ui/segmented";
import { SearchField } from "~/ui/search-field";
import { type Column, type Sorting, Table } from "~/ui/table";
import { SORT_KEYS, type SortKey, matchesSearch, sortRows } from "./-holdings/rows";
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
  { value: "none", label: "不分组" },
] as const;
type Grouping = (typeof groupings)[number]["value"];

export const Route = createFileRoute("/holdings/")({
  validateSearch: z.object({
    by: z.enum(["category", "account", "none"]).optional().catch(undefined),
    sort: z.enum(SORT_KEYS).optional().catch(undefined),
    asc: z.boolean().optional().catch(undefined),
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
  /** “其他收益”没有金额和占比。搜索时只列出一部分，都不写合计。 */
  value?: string;
  share?: string;
  dayGain?: string;
  gain?: string;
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
  const sorting = (): Sorting & { by: SortKey } => ({
    by: search().sort ?? "value",
    ascending: search().asc ?? false,
  });
  const [query, setQuery] = createSignal("");
  const columns = createColumns(by);
  /** 只有按平台看时，才把几个账户里的同一资产分开列。 */
  const listed = () => (by() === "account" ? "assets" : "merged");
  const dust = () => props.holdings.dust[listed()];
  const groups = (): Group[] => {
    const words = query().trim();
    const rows = sortRows(
      props.holdings[listed()].filter(
        // 搜索时小额资产也要能找到。
        (asset) => (words ? matchesSearch(asset, words) : !(hideDust() && asset.isDust)),
      ),
      sorting(),
    );
    const grouping = by();
    const found: Group[] =
      grouping === "none"
        ? [{ key: "all", label: "全部资产", ...props.holdings.total, rows }]
        : props.holdings.groups[grouping].map((group) => ({
            ...group,
            rows: rows.filter((asset) => asset[grouping] === group.key),
          }));
    const shown = found.filter((group) => group.rows.length > 0);
    if (words) return shown.map(({ key, label, rows: members }) => ({ key, label, rows: members }));
    return [...shown, ...leftoverGroup(props.holdings.leftover)];
  };

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">
          持仓{" "}
          <span class="font-normal text-muted">
            {props.holdings[listed()].length} 项，共{" "}
            <Money value={props.holdings.total.value} cents="normal" />
          </span>
        </h1>
        <div class="flex flex-wrap items-center gap-2 max-sm:w-full">
          <SearchField label="搜索名称或代码" value={query()} onChange={setQuery} />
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
      </div>
      <Show when={props.holdings.since}>
        {(since) => (
          <p class="mt-1 text-caption text-muted">
            累计收益共 <Money value={props.holdings.total.gain} signed colored cents="normal" />
            ，从 {formatDate(since())}
            算起，包括已经卖出的。未实现盈亏按平台给出的成本价计算，目前只有长桥和 IBKR 提供。
          </p>
        )}
      </Show>
      <Show when={dust().count > 0}>
        <div class="mt-1 w-fit text-caption text-muted">
          <Checkbox
            checked={hideDust()}
            onChange={changeHideDust}
            label={
              <>
                隐藏不到 1 美元的资产（{dust().count} 项，共{" "}
                <Money value={dust().value} cents="normal" />
                ，仍计入合计）
              </>
            }
          />
        </div>
      </Show>
      <div class="mt-4">
        <Table
          label="持仓"
          columns={columns}
          groups={groups()}
          rowKey={(row) => row.key}
          sorting={sorting()}
          onSort={({ by: key, ascending }) =>
            navigate({
              to: "/holdings",
              search: {
                ...search(),
                sort: key === "value" ? undefined : (key as SortKey),
                asc: ascending || undefined,
              },
              replace: true,
              resetScroll: false,
            })
          }
        />
        <Show when={groups().length === 0}>
          <p class="mt-3 text-muted">没有找到“{query().trim()}”。</p>
        </Show>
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

/** 只有给出成本的平台才有。 */
const unrealizedOf = (row: Asset | Leftover) => "legs" in row && row.unrealized;

/** 有详情页的资产。 */
const linkedId = (row: Asset | Leftover) => "legs" in row && row.instrumentId;

const Nothing = () => <span class="text-muted">—</span>;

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
        <Show when={linkedId(row())} fallback={row().name}>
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
    sort: "value",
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
    sort: "day",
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
    group: (group) => (
      <Show when={group().dayGain}>
        {(value) => <Money value={value()} signed colored cents="normal" />}
      </Show>
    ),
  },
  {
    header: "未实现盈亏",
    sort: "unrealized",
    numeric: true,
    hideNarrow: "medium",
    cell: (row) => (
      <Show when={unrealizedOf(row())} fallback={<Nothing />}>
        {(unrealized) => (
          <>
            <Money value={unrealized().gain} signed colored cents="normal" />
            <Show when={unrealized().rate}>
              {(rate) => (
                <span class="block text-caption">
                  <Percent value={rate()} signed colored />
                </span>
              )}
            </Show>
          </>
        )}
      </Show>
    ),
  },
  {
    header: "累计收益",
    sort: "gain",
    numeric: true,
    hideNarrow: true,
    cell: (row) => <Money value={row().gain} signed colored cents="normal" />,
    group: (group) => (
      <Show when={group().gain}>
        {(value) => <Money value={value()} signed colored cents="normal" />}
      </Show>
    ),
  },
];

/** 名称下面的小字：代码、所在平台或类别，以及估值需要说明的地方。 */
function Detail(props: { asset: Asset; by: Grouping }) {
  const place = () => (props.by === "account" ? props.asset.category : props.asset.accountName);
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
