import { createFileRoute, useNavigate, useRouter } from "@tanstack/solid-router";
import { createServerFn } from "@tanstack/solid-start";
import { Show, createSignal } from "solid-js";
import { z } from "zod";
import { getDb } from "~/server/db/client";
import { cashFlowCategory } from "~/server/db/schema";
import { currentDisplay } from "~/server/display";
import { getCashFlows, reclassifyCashFlow } from "~/server/portfolio/cash-flows";
import { present } from "~/server/portfolio/present";
import { readConsistently } from "~/server/portfolio/read";
import { getProvider } from "~/server/providers/registry";
import { AddSourceLink } from "~/ui/add-source-link";
import { Button } from "~/ui/button";
import { DisplayScope } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { Equation } from "~/ui/equation";
import { Money } from "~/ui/money";
import { Notice } from "~/ui/notice";
import { type Column, Table } from "~/ui/table";

const PAGE_SIZE = 50;
const countSchema = z.number().int().min(PAGE_SIZE).max(10_000);

const loadCashFlows = createServerFn({ method: "GET" })
  .validator(z.object({ limit: countSchema }))
  .handler(async ({ data }) => {
    const settings = currentDisplay();
    const { currency } = settings;
    const result = await readConsistently(getDb(), (tx) =>
      getCashFlows(tx, { currency, limit: data.limit }),
    );
    return { settings, result: present(result, settings) };
  });

const reclassify = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accountId: z.number().int(),
      date: z.iso.date(),
      category: z.enum(cashFlowCategory.enumValues),
    }),
  )
  .handler(({ data }) =>
    reclassifyCashFlow(
      { db: getDb(), findProvider: getProvider },
      data.accountId,
      data.date,
      data.category,
    ),
  );

export const Route = createFileRoute("/cash-flows")({
  validateSearch: z.object({ show: countSchema.optional().catch(undefined) }),
  loaderDeps: ({ search }) => ({ limit: search.show ?? PAGE_SIZE }),
  loader: ({ deps }) => loadCashFlows({ data: deps }),
  component: CashFlowsPage,
});

type Result = Awaited<ReturnType<typeof loadCashFlows>>["result"];
type Flow = Result["flows"][number];

function CashFlowsPage() {
  const data = Route.useLoaderData();
  return (
    <DisplayScope settings={data().settings}>
      <Show
        when={data().result.count > 0}
        fallback={
          <EmptyPage
            title="出入金"
            message="添加数据源后，这里会列出每一笔入金和出金。"
            action={<AddSourceLink />}
          />
        }
      >
        <Content result={data().result} />
      </Show>
    </DisplayScope>
  );
}

function Content(props: { result: Result }) {
  const router = useRouter();
  const navigate = useNavigate();
  const [failed, setFailed] = createSignal(false);

  const toggle = async (flow: Flow) => {
    const { accountId, date } = flow;
    const category = flow.category === "income" ? "transfer" : "income";
    try {
      await reclassify({ data: { accountId, date, category } });
      setFailed(false);
    } catch {
      setFailed(true);
    }
    await router.invalidate();
  };
  const columns = createColumns(toggle);
  const remaining = () => props.result.count - props.result.flows.length;

  return (
    <>
      <h1 class="text-title font-semibold">出入金</h1>
      <p class="text-muted">这里的金额不算收益。空投、分红等可以改记为收益。</p>
      <Equation
        terms={[
          { label: "累计入金", value: props.result.deposits },
          { label: "累计出金", value: props.result.withdrawals, operator: "−" },
        ]}
        result={{ label: "净入金", value: props.result.net }}
      />
      <Show when={failed()}>
        <Notice>没有改成功，这条记录可能刚刚变化了。请再试一次。</Notice>
      </Show>
      <Table
        label="出入金"
        columns={columns}
        rows={props.result.flows}
        rowKey={(flow) => flow.key}
      />
      <Show when={remaining() > 0}>
        <div class="mt-4 flex items-center gap-3">
          <Button
            onClick={() =>
              navigate({
                to: "/cash-flows",
                search: { show: props.result.flows.length + PAGE_SIZE },
                replace: true,
                resetScroll: false,
              })
            }
          >
            再显示 {Math.min(PAGE_SIZE, remaining())} 条
          </Button>
          <span class="text-caption text-muted">共 {props.result.count} 条</span>
        </div>
      </Show>
    </>
  );
}

const sources: Record<Flow["source"], string> = {
  platform: "平台记录",
  inferred: "根据持仓变化识别",
  initial: "首次接入",
};

const createColumns = (toggle: (flow: Flow) => Promise<void>): Column<Flow>[] => [
  { header: "日期", cell: (flow) => <span class="whitespace-nowrap">{flow().date}</span> },
  { header: "平台", cell: (flow) => flow().accountName },
  {
    header: "金额",
    numeric: true,
    cell: (flow) => (
      <Show when={flow().amount} fallback={<span class="text-warn">没有价格</span>}>
        {(amount) => <Money value={amount()} signed colored={flow().category === "income"} />}
      </Show>
    ),
  },
  {
    header: "来源",
    hideNarrow: true,
    cell: (flow) => (
      <span class="text-muted">
        {flow().category === "income" ? "已改记为收益" : sources[flow().source]}
      </span>
    ),
  },
  {
    header: "处理",
    numeric: true,
    cell: (flow) => (
      <Show when={flow().source === "inferred"} fallback={<span class="text-muted">已确认</span>}>
        <Button variant="text" onClick={() => toggle(flow())}>
          {actionLabel(flow())}
        </Button>
      </Show>
    ),
  },
];

function actionLabel({ category, outgoing }: Flow) {
  if (category === "income") return outgoing ? "改回出金" : "改回入金";
  return outgoing ? "记为亏损" : "记为收益";
}
