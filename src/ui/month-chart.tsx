import { crosshair, defineChart, dot, rect, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scaleOrdinal } from "@tanstack/charts/scales/ordinal";
import { Show, createMemo } from "solid-js";
import { useDisplay } from "./display";
import { type Direction, formatMoney, formatPercent } from "./format";
import { Money } from "./money";
import { type MonthPoint, layoutMonthChart, monthTicks } from "./month-chart-data";
import { Percent } from "./percent";
import { TimeChart } from "./time-chart";

export type { MonthPoint } from "./month-chart-data";

// 像素尺寸。右侧和走势图一样宽。
const TOP = 10;
const RIGHT = 58;
const MONTH_AXIS = 18;
/** 标签的一半宽度，离左边太近时靠左对齐。 */
const HALF_LABEL = 20;

const colors = scaleOrdinal<Direction, string>(
  ["gain", "loss", "flat"],
  ["var(--gain)", "var(--loss)", "var(--line-strong)"],
);

function defineMonthChart(months: readonly MonthPoint[]) {
  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width, height }) => {
      const slot = (width - RIGHT) / months.length;
      const { mine, others, bottom, top, ticks } = layoutMonthChart(months, slot);
      const last = months.length - 0.5;
      const ratePerPixel = (top - bottom) / (height - TOP - MONTH_AXIS);
      /** 接近 0 的也画出一条线。 */
      const tipOf = (rate: number) =>
        rate < 0 ? Math.min(rate, -ratePerPixel) : Math.max(rate, ratePerPixel);
      return {
        margin: { top: TOP, right: RIGHT, bottom: MONTH_AXIS, left: 0 },
        scales: {
          x: { scale: scaleLinear().domain([-0.5, last]), axis: false },
          y: { scale: scaleLinear().domain([bottom, top]), axis: false },
        },
        color: { scale: colors },
        marks: [
          ruleY(ticks, { y: "value", stroke: "var(--line)", strokeOpacity: 1 }),
          decorative(
            text(ticks, {
              x: () => last,
              y: "value",
              text: "label",
              dx: 8,
              dy: 1,
              anchor: "start",
              fill: "var(--muted)",
            }),
          ),
          decorative(
            rect(mine, {
              x1: "from",
              x2: "to",
              y1: () => 0,
              y2: (bar) => tipOf(bar.rate),
              color: "direction",
              inset: 0,
            }),
          ),
          decorative(
            rect(others, {
              x1: "from",
              x2: "to",
              y1: () => 0,
              y2: (bar) => tipOf(bar.rate),
              fill: "var(--line-strong)",
              inset: 0,
            }),
          ),
          ruleY([0], { stroke: "var(--line-strong)", strokeOpacity: 1 }),
          // 看不见的点，每个月一个，用来选中。
          dot(
            months.map((_, index) => ({ index })),
            { x: "index", y: () => 0, r: 0, fill: "none" },
          ),
          decorative(
            text(monthTicks(months, width < 480 ? 4 : 8), {
              x: "index",
              y: () => bottom,
              text: "label",
              anchor: ({ index }) => ((index + 0.5) * slot < HALF_LABEL ? "start" : "middle"),
              dy: 11,
              fill: "var(--muted)",
            }),
          ),
          crosshair({ x: { stroke: "var(--muted)", strokeOpacity: 1 }, y: false }),
        ],
      };
    },
  });
}

const monthLabel = (month: string) => {
  const [year, number] = month.split("-");
  return `${year} 年 ${Number(number)} 月`;
};

interface MonthChartProps {
  months: readonly MonthPoint[];
  /** 用来比较的指数的名称。没有它的行情时为空。 */
  compared: string | null;
  /** 给屏幕阅读器用的名称，如“月度收益”。 */
  label: string;
}

/** 每个月的收益率，旁边是指数同期的涨跌幅。 */
export function MonthChart(props: MonthChartProps) {
  return (
    <Show
      when={props.months.length > 0}
      fallback={<p class="grid h-40 place-items-center text-muted">还没有月度收益。</p>}
    >
      <Plot {...props} />
    </Show>
  );
}

function Plot(props: MonthChartProps) {
  const display = useDisplay();
  const definition = createMemo(() => defineMonthChart(props.months));
  const spoken = (index: number) => {
    const { month, rate, gain, compared } = props.months[index]!;
    const read = (value: string) => formatPercent(value, { digits: 2, signed: true });
    const options = { currency: display.currency(), hidden: display.hidden(), signed: true };
    return [
      monthLabel(month),
      `我的 TWR ${read(rate)}`,
      `收益 ${formatMoney(gain, options)}`,
      ...(compared === null ? [] : [`${props.compared} ${read(compared)}`]),
    ].join("，");
  };
  return (
    <TimeChart
      points={props.months}
      label={props.label}
      definition={definition()}
      spoken={spoken}
      size="short"
    >
      {(active) => {
        const reading = () => props.months[active()]!;
        return (
          <>
            <span class="text-muted">{monthLabel(reading().month)}</span>
            <span>
              我的 TWR <Percent value={reading().rate} signed colored />
            </span>
            <span>
              收益 <Money value={reading().gain} signed colored />
            </span>
            <Show when={reading().compared}>
              {(compared) => (
                <span>
                  <span class="mr-1.5 inline-block size-2.5 rounded-xs bg-line-strong" />
                  {props.compared} <Percent value={compared()} signed colored />
                </span>
              )}
            </Show>
          </>
        );
      }}
    </TimeChart>
  );
}
