import { createFileRoute, notFound } from "@tanstack/solid-router";
import { Decimal } from "decimal.js";
import type { JSX } from "@solidjs/web";
import { For, createMemo, createSignal } from "solid-js";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { DisplayContext } from "~/ui/display";
import { type Currency, sharesOf } from "~/ui/format";
import { Money } from "~/ui/money";
import { MonthChart } from "~/ui/month-chart";
import { Notice } from "~/ui/notice";
import { Percent } from "~/ui/percent";
import { RateChart } from "~/ui/rate-chart";
import { Segmented } from "~/ui/segmented";
import { Select } from "~/ui/select";
import { ShareBar } from "~/ui/share-bar";
import { ShareHistory } from "~/ui/share-history";
import { ShareLegend } from "~/ui/share-legend";
import { type Column, Table } from "~/ui/table";
import { TextField } from "~/ui/text-field";
import { ValueChart, type ValuePoint } from "~/ui/value-chart";

export const Route = createFileRoute("/dev/ui")({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: Showcase,
});

const perUsd: Record<Currency, number> = { USD: 1, CNY: 7.02, HKD: 7.78 };

interface Holding {
  id: string;
  name: string;
  detail: string;
  category: string;
  value: number;
  change: number;
  profit: number;
}

const holdings: Holding[] = (
  [
    ["标普 500 ETF", "VOO · IBKR", "美股", 52400, 0.42, 7200],
    ["英伟达", "NVDA · IBKR", "美股", 31800, 1.86, 9400],
    ["苹果", "AAPL · 长桥", "美股", 18650, -0.35, 1350],
    ["腾讯控股", "0700.HK · 长桥", "港股", 24900, -1.12, 2600],
    ["贵州茅台", "600519 · 手动录入", "A 股", 14300, 0.28, -1180],
    ["沪深 300 指数基金", "场外基金 · 手动录入", "基金", 11200, 0.15, 420],
    ["比特币", "BTC · 币安", "加密货币", 46200, 2.31, 8900],
    ["以太坊", "ETH · OKX", "加密货币", 17900, 1.74, -1640],
    ["Aave V3", "EVM 钱包", "DeFi", 12600, 0, 0],
    ["Uniswap V3", "EVM 钱包", "DeFi", 8450, 0.9, 310],
    ["美元现金", "USD · IBKR", "现金", 9800, 0, 0],
    ["USDT", "稳定币 · Gate", "现金", 6300, 0, 0],
    ["USDT", "稳定币 · Bitget", "现金", 4100, 0, 0],
  ] as const
).map(([name, detail, category, value, change, profit]) => ({
  id: `${name} ${detail}`,
  name,
  detail,
  category,
  value,
  change: change / 100,
  profit,
}));

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const dayGain = (holding: Holding) => holding.value - holding.value / (1 + holding.change);
const total = sum(holdings.map((holding) => holding.value));

const flows = new Map([
  ["2025-11-03", 15000],
  ["2026-01-12", 20000],
  ["2026-03-16", 12000],
  ["2026-05-08", -8000],
  ["2026-07-20", 18000],
  ["2026-09-14", 10000],
  ["2026-11-16", -5000],
  ["2026-12-14", 6000],
]);

/** 与设计稿用同一套伪随机数据，方便对照截图。 */
function createHistory() {
  const start = Date.UTC(2025, 9, 1);
  const dates = Array.from({ length: 450 }, (_, index) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10),
  );
  let seed = 11;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const gains = dates.map((date, index) => {
    if (index === 0) return 0;
    const weekend = new Date(date).getUTCDay() % 6 === 0;
    return (random() + random() + random() - 1.5) * 2600 * (weekend ? 0.35 : 1);
  });
  const profit = sum(holdings.map((holding) => holding.profit));
  gains[gains.length - 1] = sum(holdings.map(dayGain));
  const correction = (profit - sum(gains)) / (gains.length - 2);
  let value = total - profit - sum([...flows.values()]);
  return dates.map((date, index) => {
    const gain = gains[index]! + (index > 0 && index < gains.length - 1 ? correction : 0);
    const flow = flows.get(date) ?? 0;
    if (index > 0) value += gain + flow;
    return { date, value, gain, flow };
  });
}

const history = createHistory();

const ranges = [
  { value: "1w", label: "1 周", from: history.length - 8 },
  { value: "1m", label: "1 月", from: history.length - 31 },
  { value: "3m", label: "3 月", from: history.length - 91 },
  { value: "ytd", label: "今年", from: 91 },
  { value: "1y", label: "1 年", from: history.length - 366 },
  { value: "all", label: "全部", from: 0 },
] as const;
type Range = (typeof ranges)[number]["value"];

const currencies = (["USD", "CNY", "HKD"] as const).map((value) => ({ value, label: value }));

interface HoldingGroup {
  key: string;
  rows: Holding[];
}

const groups: HoldingGroup[] = [...new Set(holdings.map((holding) => holding.category))]
  .map((key) => ({ key, rows: holdings.filter((holding) => holding.category === key) }))
  .sort((a, b) => groupValue(b) - groupValue(a));

function groupValue(group: HoldingGroup) {
  return sum(group.rows.map((holding) => holding.value));
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="mt-8 first:mt-0">
      <h2 class="text-title font-semibold">{props.title}</h2>
      <div class="mt-4 grid gap-4">{props.children}</div>
    </section>
  );
}

function Row(props: { children: JSX.Element }) {
  return <div class="flex flex-wrap items-center gap-3">{props.children}</div>;
}

function Showcase() {
  const [currency, setCurrency] = createSignal<Currency>("USD");
  const [hidden, setHidden] = createSignal(false);
  const [range, setRange] = createSignal<Range>("ytd");
  const [chartCase, setChartCase] = createSignal<ChartCase>("normal");
  const [secret, setSecret] = createSignal("");
  const [quantity, setQuantity] = createSignal("12.5");
  const [frequency, setFrequency] = createSignal("recommended");
  const [open, setOpen] = createSignal(false);
  const [updated, setUpdated] = createSignal(0);

  const amount = (value: number) => new Decimal(value * perUsd[currency()]).toFixed(8);

  const points = createMemo((): ValuePoint[] => {
    if (chartCase() === "empty") return [];
    const from = ranges.find((option) => option.value === range())!.from;
    let principal = history[from]!.value;
    const selected = history.slice(from).map((day, index) => {
      if (index > 0) principal += day.flow;
      return {
        date: day.date,
        value: amount(day.value),
        principal: amount(principal),
        gain: amount(day.gain),
      };
    });
    if (chartCase() === "single") return selected.slice(-1);
    if (chartCase() === "flat") {
      return selected.map((point) => ({
        ...point,
        value: "5200",
        principal: "5200",
        gain: "0",
      }));
    }
    return selected;
  });

  /** 由同一份走势算出收益率，指数是按比例变化的假数据。 */
  const rates = createMemo(() => {
    let growth = 1;
    let peak = 1;
    const mine = points().map((point, index, all) => {
      if (index > 0) growth *= 1 + Number(point.gain) / Number(all[index - 1]!.value);
      peak = Math.max(peak, growth);
      const drawdown = (growth / peak - 1).toFixed(8);
      return { date: point.date, rate: (growth - 1).toFixed(8), drawdown };
    });
    const scaled = (factor: number, wave: number) =>
      mine.map(({ rate }, index) =>
        (Number(rate) * factor + Math.sin(index / 9) * wave * Math.min(index / 60, 1)).toFixed(8),
      );
    const others = [
      { symbol: "SPX", name: "标普 500", rates: scaled(0.7, 0.015) },
      { symbol: "IXIC", name: "纳斯达克", rates: scaled(1.2, 0.03) },
      { symbol: "HSI", name: "恒生指数", rates: scaled(-0.4, 0.04) },
      { symbol: "CSI300", name: "沪深 300", rates: scaled(0.2, -0.03) },
      { symbol: "BTC", name: "比特币", rates: scaled(1.8, -0.08) },
    ];
    const maxDrawdown = Math.min(0, ...mine.map(({ drawdown }) => Number(drawdown)));
    return { mine, others, maxDrawdown: String(maxDrawdown) };
  });
  const [shownLines, setShownLines] = createSignal<readonly string[]>(["SPX", "IXIC"]);
  const months = Array.from({ length: 15 }, (_, index) => ({
    month: new Date(Date.UTC(2025, 9 + index, 1)).toISOString().slice(0, 7),
    rate: (Math.sin(index * 1.7) * 0.08).toFixed(6),
    gain: (Math.sin(index * 1.7) * 18000).toFixed(2),
    compared: (Math.cos(index * 1.3) * 0.04).toFixed(6),
  }));

  const shareItems = () =>
    groups.map((group) => ({ label: group.key, value: amount(groupValue(group)) }));
  const share = (value: number) => sharesOf([String(value), String(total - value)])[0]!;

  const holdingColumns: Column<Holding, HoldingGroup>[] = [
    {
      header: "资产",
      cell: (row) => (
        <>
          {row().name}
          <br />
          <span class="text-caption text-muted">{row().detail}</span>
        </>
      ),
      group: (group) => group().key,
    },
    {
      header: "金额",
      numeric: true,
      cell: (row) => <Money value={amount(row().value)} />,
      group: (group) => <Money value={amount(groupValue(group()))} />,
    },
    {
      header: "占比",
      numeric: true,
      hideNarrow: true,
      cell: (row) => (
        <span class="text-muted">
          <Percent value={share(row().value)} digits={1} />
        </span>
      ),
      group: (group) => <Percent value={share(groupValue(group()))} digits={1} />,
    },
    {
      header: "今日",
      numeric: true,
      cell: (row) => <Percent value={String(row().change)} signed colored />,
      group: (group) => <Money value={amount(sum(group().rows.map(dayGain)))} signed colored />,
    },
    {
      header: "累计收益",
      numeric: true,
      hideNarrow: true,
      cell: (row) => <Money value={amount(row().profit)} signed colored />,
      group: (group) => (
        <Money value={amount(sum(group().rows.map((row) => row.profit)))} signed colored />
      ),
    },
  ];

  const sources = () => [
    { name: "IBKR", value: 94000, method: "Token", updatedAt: "今天 07:30" },
    {
      name: "币安",
      value: 46200,
      method: "API key",
      updatedAt: updated() ? `刚刚更新 ${updated()} 次` : "3 分钟前",
    },
  ];
  const sourceColumns: Column<ReturnType<typeof sources>[number]>[] = [
    { header: "平台", cell: (row) => row().name },
    { header: "金额", numeric: true, cell: (row) => <Money value={amount(row().value)} /> },
    { header: "连接方式", hideNarrow: true, cell: (row) => row().method },
    { header: "上次更新", cell: (row) => <span class="text-muted">{row().updatedAt}</span> },
    {
      header: "操作",
      numeric: true,
      cell: () => (
        <Button
          variant="text"
          onClick={async () => {
            await new Promise((resolve) => setTimeout(resolve, 600));
            setUpdated((count) => count + 1);
          }}
        >
          更新
        </Button>
      ),
    },
  ];

  return (
    <DisplayContext value={{ currency, hidden }}>
      <div class="mb-8 flex flex-wrap items-center gap-3">
        <h1 class="flex-1 text-title font-semibold whitespace-nowrap">组件展示</h1>
        <Segmented
          label="货币单位"
          options={currencies}
          value={currency()}
          onChange={setCurrency}
        />
        <Button onClick={() => setHidden((value) => !value)}>
          {hidden() ? "显示金额" : "隐藏金额"}
        </Button>
      </div>

      <Section title="资产与本金">
        <Row>
          <Segmented
            label="时间范围"
            options={ranges}
            value={range()}
            onChange={setRange}
            stretch
          />
          <Segmented
            label="走势图数据"
            options={chartCases}
            value={chartCase()}
            onChange={setChartCase}
            stretch
          />
        </Row>
        <ValueChart
          points={points()}
          label="资产与本金走势"
          incompleteBefore={chartCase() === "incomplete" ? "2026-11-30" : undefined}
        />
      </Section>

      <Section title="收益率对比">
        <RateChart
          points={rates().mine}
          others={rates().others}
          maxDrawdown={rates().maxDrawdown}
          shown={shownLines()}
          onShownChange={setShownLines}
          label="收益率对比"
          incompleteBefore={chartCase() === "incomplete" ? "2026-11-30" : undefined}
        />
      </Section>

      <Section title="月度收益">
        <MonthChart months={months} compared="标普 500" label="月度收益" />
      </Section>

      <Section title="资产分布">
        <div>
          <ShareBar items={shareItems()} />
          <div class="mt-3">
            <ShareLegend items={shareItems()} />
          </div>
          <div class="mt-6">
            <ShareHistory
              days={points().map(({ date }) => date)}
              series={[
                {
                  label: "美股",
                  shares: points().map((_, index) => (0.7 - index / 1500).toFixed(4)),
                },
                {
                  label: "现金",
                  shares: points().map((_, index) => (0.35 + index / 1500).toFixed(4)),
                },
                { label: "期权", shares: points().map(() => "-0.05") },
              ]}
              label="类别占比变化"
            />
          </div>
        </div>
      </Section>

      <Section title="金额和涨跌幅">
        <p class="text-total font-semibold tracking-[-0.03em]">
          <Money value={amount(total)} cents="small" />
        </p>
        <Row>
          <For each={["1234567.891", "-9876.54", "0.3", "0"]}>
            {(value) => (
              <>
                <Money value={value} signed colored />
                <Money value={value} />
              </>
            )}
          </For>
        </Row>
        <Row>
          <For each={["0.0142", "-0.0035", "0"]}>
            {(value) => <Percent value={value} signed colored />}
          </For>
          <Percent value="0.273" digits={1} />
        </Row>
      </Section>

      <Section title="按钮">
        <Row>
          <Button variant="primary" onClick={() => setOpen(true)}>
            打开对话框
          </Button>
          <Button onClick={() => new Promise((resolve) => setTimeout(resolve, 1500))}>
            处理 1.5 秒
          </Button>
          <Button variant="text">文字操作</Button>
        </Row>
        <Row>
          <Button variant="primary" disabled>
            主要不可用
          </Button>
          <Button disabled>次要不可用</Button>
          <Button variant="text" disabled>
            文字不可用
          </Button>
        </Row>
      </Section>

      <Section title="表单">
        <form
          class="grid max-w-110 gap-4 rounded-control border border-line bg-raised p-6"
          onSubmit={(event) => event.preventDefault()}
        >
          <TextField
            label="Secret key"
            type="password"
            value={secret()}
            onChange={setSecret}
            hint="密钥会加密保存。"
            required
          />
          <TextField
            label="持有数量"
            inputmode="decimal"
            value={quantity()}
            onChange={setQuantity}
            error={Number.isNaN(Number(quantity())) ? "请填写数字。" : undefined}
          />
          <TextField label="钱包地址" value="" onChange={() => {}} placeholder="0x…" disabled />
          <Select
            label="更新频率"
            options={frequencies}
            value={frequency()}
            onChange={setFrequency}
          />
          <div>
            <Button variant="primary" type="submit">
              测试并保存
            </Button>
          </div>
        </form>
      </Section>

      <Section title="提示条">
        <Notice action={<Button>重新连接</Button>}>
          <b>Bitget 的 API key 已失效。</b>总资产仍按上次的 <Money value={amount(4100)} /> 计算（12
          月 22 日）。
        </Notice>
        <Notice>数据每小时更新一次。</Notice>
      </Section>

      <Section title="表格">
        <Table label="持仓" columns={holdingColumns} groups={groups} rowKey={(row) => row.id} />
        <Table label="数据源" columns={sourceColumns} rows={sources()} rowKey={(row) => row.name} />
      </Section>

      <Dialog
        open={open()}
        onClose={() => setOpen(false)}
        title="删除币安"
        description="会删除这个平台的持仓和 2026 年 3 月以来的历史数据，无法恢复。"
        actions={
          <>
            <Button onClick={() => setOpen(false)}>取消</Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              删除
            </Button>
          </>
        }
      >
        <TextField label="输入平台名称确认" value={secret()} onChange={setSecret} />
      </Dialog>
    </DisplayContext>
  );
}

const frequencies = [
  { value: "recommended", label: "使用推荐设置" },
  { value: "hourly", label: "每小时" },
  { value: "daily", label: "每天" },
  { value: "manual", label: "只手动更新" },
];

const chartCases = [
  { value: "normal", label: "完整" },
  { value: "incomplete", label: "不完整" },
  { value: "flat", label: "不变" },
  { value: "single", label: "1 个点" },
  { value: "empty", label: "没有数据" },
] as const;
type ChartCase = (typeof chartCases)[number]["value"];
