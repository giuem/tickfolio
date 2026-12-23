import { Link, createFileRoute, notFound } from "@tanstack/solid-router";
import { Show, createSignal } from "solid-js";
import { type ManualHoldingView, loadManualAccount } from "~/server/accounts/functions";
import { Button } from "~/ui/button";
import { DisplayScope } from "~/ui/display";
import { formatDate, formatNumber } from "~/ui/format";
import { Money } from "~/ui/money";
import { type Column, Table } from "~/ui/table";
import { EntryDialog } from "./-sources/entry-dialog";
import { assetDetail, assetKey } from "./-sources/labels";
import { refreshWhile } from "./-sources/submit";

export const Route = createFileRoute("/sources/$accountId")({
  loader: async ({ params }) => {
    const accountId = Number(params.accountId);
    const account =
      Number.isSafeInteger(accountId) && accountId > 0
        ? await loadManualAccount({ data: { accountId } })
        : undefined;
    if (!account) throw notFound();
    return account;
  },
  component: ManualAccountPage,
});

type Editing = { asset: "new" } | { asset: string };

function ManualAccountPage() {
  const data = Route.useLoaderData();
  const [editing, setEditing] = createSignal<Editing>();
  // 刚添加的资产可能还没有取到价格。
  refreshWhile(() => data().holdings.some((row) => row.isListed && row.value === undefined), 5_000);

  const edited = () => {
    const current = editing();
    return data().holdings.find((row) => assetKey(row.instrument) === current?.asset);
  };

  const columns: Column<ManualHoldingView>[] = [
    {
      header: "资产",
      cell: (row) => (
        <>
          {row().instrument.name}
          <br />
          <span class="text-caption text-muted">{assetDetail(row().instrument)}</span>
        </>
      ),
    },
    {
      header: "数量",
      numeric: true,
      cell: (row) => <Held row={row()} />,
    },
    {
      header: "单价",
      numeric: true,
      hideNarrow: true,
      cell: (row) => (
        <Show when={row().price} fallback={<span class="text-muted">—</span>}>
          {(price) => (
            <>
              {formatNumber(price().value)} {price().currency}
              <br />
              <span class="text-caption text-muted">{priceDay(price().day, data().today)}</span>
            </>
          )}
        </Show>
      ),
    },
    {
      header: "金额",
      numeric: true,
      cell: (row) => (
        <Show when={row().value} fallback={<span class="text-muted">没有价格</span>}>
          {(value) => <Money value={value()} />}
        </Show>
      ),
    },
    {
      header: "操作",
      numeric: true,
      cell: (row) => (
        <Button variant="text" onClick={() => setEditing({ asset: assetKey(row().instrument) })}>
          修改
        </Button>
      ),
    },
  ];

  return (
    <DisplayScope settings={data().settings}>
      <Link to="/sources" class="text-accent hover:underline">
        ← 数据源
      </Link>
      <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">{data().name}</h1>
        <Button variant="primary" onClick={() => setEditing({ asset: "new" })}>
          添加资产
        </Button>
      </div>
      <div class="mt-4">
        <Show
          when={data().holdings.length > 0}
          fallback={
            <p class="text-muted">还没有资产。添加后，股票、基金和加密货币的价格会自动更新。</p>
          }
        >
          <Table
            label={`${data().name}的资产`}
            columns={columns}
            rows={data().holdings}
            rowKey={(row) => assetKey(row.instrument)}
          />
        </Show>
      </div>
      <Show when={editing()}>
        <EntryDialog account={data()} holding={edited()} onClose={() => setEditing(undefined)} />
      </Show>
    </DisplayScope>
  );
}

function Held(props: { row: ManualHoldingView }) {
  const quantity = () => {
    const { held } = props.row;
    return held?.mode === "quantity" ? held.value : undefined;
  };
  return (
    <Show
      when={quantity()}
      fallback={<span class="text-muted">{props.row.held ? "只填了金额" : "••••"}</span>}
    >
      {(value) => <>{formatNumber(value())}</>}
    </Show>
  );
}

const priceDay = (day: string, today: string) =>
  day === today ? "今天" : formatDate(day).slice(day.slice(0, 4) === today.slice(0, 4) ? 7 : 0);
