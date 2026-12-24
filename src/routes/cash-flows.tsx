import { createFileRoute, useNavigate } from "@tanstack/solid-router";
import { Show, createSignal } from "solid-js";
import { z } from "zod";
import { type CashFlowPage, type Flow, loadCashFlows } from "~/server/portfolio/functions";
import { AddSourceLink } from "~/ui/add-source-link";
import { Button } from "~/ui/button";
import { DisplayScope, useDisplay } from "~/ui/display";
import { EmptyPage } from "~/ui/empty-page";
import { Equation } from "~/ui/equation";
import { Money } from "~/ui/money";
import { type Column, Table } from "~/ui/table";
import { ContributionDialog } from "./-cash-flows/contribution-dialog";
import { categoryLabel, CorrectDialog } from "./-cash-flows/correct-dialog";
import { TagFilter } from "./-tags/tag-filter";
import { tagSchema } from "./-tags/tag-schema";

const PAGE_SIZE = 50;
const countSchema = z.number().int().min(PAGE_SIZE).max(10_000);

export const Route = createFileRoute("/cash-flows")({
  validateSearch: z.object({
    show: countSchema.optional().catch(undefined),
    tag: tagSchema.catch(undefined),
  }),
  loaderDeps: ({ search }) => ({ limit: search.show ?? PAGE_SIZE, tag: search.tag }),
  loader: ({ deps }) => loadCashFlows({ data: deps }),
  component: CashFlowsPage,
});

type Result = CashFlowPage["result"];

function CashFlowsPage() {
  const data = Route.useLoaderData();
  /** 正在录入新的一笔，或者正在处理的记录的 key。 */
  const [opened, setOpened] = createSignal<string>();
  const selected = () => data().result.flows.find((flow) => flow.key === opened());
  const close = () => setOpened(undefined);
  const hasTargets = () => data().targets.accounts.length > 0 || data().targets.tags.length > 0;
  return (
    <DisplayScope settings={data().settings}>
      <TagFilter filter={data().result.filter} />
      <Show
        when={hasTargets()}
        fallback={
          <EmptyPage
            title="出入金"
            message="添加数据源后，可以在这里录入投入了多少钱。"
            action={<AddSourceLink />}
          />
        }
      >
        <Content result={data().result} onOpen={setOpened} />
      </Show>
      <Show when={opened() === "new" || selected()?.entry}>
        <ContributionDialog
          flow={selected()}
          targets={data().targets}
          tag={data().result.filter.tag}
          today={data().today}
          onClose={close}
        />
      </Show>
      <Show when={selected()?.source !== "manual" && selected()}>
        {(flow) => <CorrectDialog flow={flow()} onClose={close} />}
      </Show>
    </DisplayScope>
  );
}

function Content(props: { result: Result; onOpen: (key: string) => void }) {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const columns = createColumns((key) => props.onOpen(key));
  const remaining = () => props.result.count - props.result.flows.length;

  return (
    <>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-title font-semibold">出入金</h1>
        <Button variant="primary" onClick={() => props.onOpen("new")}>
          录入投入
        </Button>
      </div>
      <p class="mt-1 text-muted">
        只有你投进投资账户的钱算投入。接入以前的投入自己录，之后的充值和提现会自动识别，不对的可以更正。
      </p>
      <Equation
        terms={[
          { label: "累计投入", value: props.result.deposits },
          { label: "累计取出", value: props.result.withdrawals, operator: "−" },
        ]}
        result={{ label: "净投入", value: props.result.net }}
      />
      <Show
        when={props.result.count > 0}
        fallback={<p class="text-muted">还没有记录，可以先录入以前投了多少。</p>}
      >
        <Table
          label="出入金"
          columns={columns}
          rows={props.result.flows}
          rowKey={(flow) => flow.key}
        />
      </Show>
      <Show when={remaining() > 0}>
        <div class="mt-4 flex items-center gap-3">
          <Button
            onClick={() =>
              navigate({
                to: "/cash-flows",
                search: { ...search(), show: props.result.flows.length + PAGE_SIZE },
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
  manual: "手动录入",
  platform: "平台记录",
  inferred: "根据持仓变化识别",
  initial: "接入时的持仓",
};

const createColumns = (open: (key: string) => void): Column<Flow>[] => [
  { header: "日期", cell: (flow) => <span class="whitespace-nowrap">{flow().date}</span> },
  {
    header: "算在",
    cell: (flow) => (
      <>
        {flow().place}
        <Show when={flow().note}>
          <span class="block text-caption text-muted">{flow().note}</span>
        </Show>
        <Show when={flow().source === "manual" && !flow().isCounted}>
          <span class="block text-caption text-warn">标签下还没有账户，暂不计入</span>
        </Show>
      </>
    ),
  },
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
    header: "类型",
    cell: (flow) => (
      <span class={flow().category === "transfer" ? "" : "text-muted"}>
        {categoryLabel(flow().category, flow().outgoing)}
      </span>
    ),
  },
  {
    header: "来源",
    hideNarrow: true,
    cell: (flow) => <span class="text-muted">{sources[flow().source]}</span>,
  },
  {
    header: "操作",
    numeric: true,
    cell: (flow) => <Action flow={flow()} onOpen={() => open(flow().key)} />,
  },
];

/** 隐藏金额时拿不到录入的原始金额，所以不能修改。 */
function Action(props: { flow: Flow; onOpen: () => void }) {
  const display = useDisplay();
  return (
    <Show
      when={props.flow.source !== "manual" || !display.hidden()}
      fallback={<span class="text-muted">—</span>}
    >
      <Button variant="text" onClick={props.onOpen}>
        {props.flow.source === "manual" ? "修改" : "更正"}
      </Button>
    </Show>
  );
}
