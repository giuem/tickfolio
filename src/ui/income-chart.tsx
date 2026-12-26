import { crosshair, defineChart, dot, rect, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { createMemo } from "solid-js";
import { useDisplay } from "./display";
import { formatAxis, formatMoney } from "./format";
import { type IncomeMonth, layoutIncomeChart } from "./income-chart-data";
import { Money } from "./money";
import { monthLabel, monthTicks } from "./month-chart-data";
import { TimeChart } from "./time-chart";

// 像素尺寸。右侧至少和走势图一样宽。
const TOP = 10;
const RIGHT = 58;
const MONTH_AXIS = 18;
const HALF_LABEL = 20;
const DIVIDEND = "var(--series-2)";
const INTEREST = "var(--series-4)";

function defineIncomeChart(months: readonly IncomeMonth[], hidden: boolean) {
  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width }) => {
      const slot = (width - RIGHT) / months.length;
      const { dividends, interests, bottom, top, span, ticks } = layoutIncomeChart(months, slot);
      const last = months.length - 0.5;
      const labels = formatAxis(ticks, span, hidden);
      const grid = ticks.map((tick, index) => ({ value: tick.toNumber(), label: labels[index]! }));
      const bars = (items: typeof dividends, fill: string) =>
        decorative(
          rect(items, {
            x1: "from",
            x2: "to",
            y1: () => 0,
            y2: "amount",
            fill,
            inset: 0,
          }),
        );
      return {
        margin: { top: TOP, right: RIGHT, bottom: MONTH_AXIS, left: 0 },
        scales: {
          x: { scale: scaleLinear().domain([-0.5, last]), axis: false },
          y: { scale: scaleLinear().domain([bottom, top]), axis: false },
        },
        marks: [
          ruleY(grid, { y: "value", stroke: "var(--line)", strokeOpacity: 1 }),
          decorative(
            text(grid, {
              x: () => last,
              y: "value",
              text: "label",
              dx: 8,
              dy: 1,
              anchor: "start",
              fill: "var(--muted)",
            }),
          ),
          bars(dividends, DIVIDEND),
          bars(interests, INTEREST),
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

/** 每个月的分红和利息。 */
export function IncomeChart(props: {
  months: readonly IncomeMonth[];
  /** 给屏幕阅读器用的名称。 */
  label: string;
}) {
  const display = useDisplay();
  const definition = createMemo(() => defineIncomeChart(props.months, display.hidden()));
  const spoken = (index: number) => {
    const { month, dividend, interest } = props.months[index]!;
    const read = (value: string) =>
      formatMoney(value, {
        currency: display.currency(),
        hidden: display.hidden(),
        signed: true,
        cents: true,
      });
    return `${monthLabel(month)}，分红 ${read(dividend)}，利息 ${read(interest)}`;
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
              <span
                class="mr-1.5 inline-block size-2.5 rounded-xs"
                style={{ background: DIVIDEND }}
              />
              分红（税后） <Money value={reading().dividend} signed cents="normal" />
            </span>
            <span>
              <span
                class="mr-1.5 inline-block size-2.5 rounded-xs"
                style={{ background: INTEREST }}
              />
              利息 <Money value={reading().interest} signed cents="normal" />
            </span>
          </>
        );
      }}
    </TimeChart>
  );
}
