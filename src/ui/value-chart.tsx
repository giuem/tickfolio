import { crosshair, defineChart, dot, lineY, rect, ruleX, ruleY, text } from "@tanstack/charts";
import { differenceY } from "@tanstack/charts/difference";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { scaleOrdinal } from "@tanstack/charts/scales/ordinal";
import { Decimal } from "decimal.js";
import { Show, createMemo } from "solid-js";
import { useDisplay } from "./display";
import { type Direction, directionOf, formatAxis, formatDate, formatMoney } from "./format";
import { Money } from "./money";
import { TimeChart } from "./time-chart";
import { toneClass } from "./tone";
import { type ValuePoint, dateTicks, incompleteDay, layoutValueChart } from "./value-chart-data";

export type { ValuePoint } from "./value-chart-data";

// 像素尺寸，和设计稿一致。
const TOP = 10;
const RIGHT = 58;
const DATE_AXIS = 18;
const GAIN_BASELINE = 42;
const GAIN_HEIGHT = 22;
const PLOT_BOTTOM = 80;

const gainColors = scaleOrdinal<Direction, string>(
  ["gain", "loss", "flat"],
  ["var(--gain)", "var(--loss)", "var(--line-strong)"],
);

function defineValueChart(
  points: readonly ValuePoint[],
  incompleteBefore: string | undefined,
  hidden: boolean,
) {
  const { firstDay, lastDay, rows, steps, bottom, span, ticks, weekly, bars } =
    layoutValueChart(points);
  const range = span.toNumber();
  const labels = formatAxis(ticks, span, hidden);
  // 金额很大时刻度文字更长，右侧要多留一些。
  const right = Math.max(RIGHT, 8 + Math.max(...labels.map((label) => label.length)) * 7);
  const grid = ticks.map((tick, index) => ({ value: tick.toNumber(), label: labels[index]! }));
  const marker = incompleteBefore ? incompleteDay(firstDay, lastDay, incompleteBefore) : null;
  const largest = Math.max(0, ...bars.map((bar) => Math.abs(bar.gain))) || 1;

  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width, height }) => {
      const plotWidth = width - right;
      // 整个绘图区共用一块画布，资产在上方，每日收益在下方，指示线贯穿两者。
      const valuePerPixel = range / (height - PLOT_BOTTOM - TOP);
      const gainPerPixel = largest / GAIN_HEIGHT;
      const dayPerPixel = (lastDay || 1) / plotWidth;
      const barWidth = Math.max(1.5, Math.min(8, (plotWidth / bars.length) * 0.5)) * dayPerPixel;
      const floor = bottom - (PLOT_BOTTOM - DATE_AXIS) * valuePerPixel;

      return {
        margin: { top: TOP, right, bottom: DATE_AXIS, left: 0 },
        scales: {
          x: { scale: scaleLinear().domain(lastDay ? [0, lastDay] : [-1, 0]), axis: false },
          y: { scale: scaleLinear().domain([floor, bottom + range]), axis: false },
          gain: {
            channel: "y",
            scale: scaleLinear().domain([
              (DATE_AXIS - GAIN_BASELINE) * gainPerPixel,
              (height - GAIN_BASELINE - TOP) * gainPerPixel,
            ]),
            axis: false,
          },
        },
        color: { scale: gainColors },
        marks: [
          ruleY(grid, { y: "value", stroke: "var(--line)", strokeOpacity: 1 }),
          decorative(
            text(grid, {
              x: () => lastDay,
              y: "value",
              text: "label",
              dx: 8,
              dy: 1,
              anchor: "start",
              fill: "var(--muted)",
            }),
          ),
          decorative(
            differenceY(rows, {
              x: "day",
              y1: "principal",
              y2: "value",
              positiveFill: "var(--gain-soft)",
              negativeFill: "var(--loss-soft)",
              fillOpacity: 1,
              stroke: "none",
              comparisonStroke: "none",
            }),
          ),
          decorative(
            lineY(steps, {
              key: "id",
              x: "day",
              y: "principal",
              stroke: "var(--line-strong)",
              strokeWidth: 1.5,
              strokeDasharray: "4 3",
              lineCap: "butt",
            }),
          ),
          lineY(rows, { x: "day", y: "value", stroke: "var(--text)", strokeWidth: 2 }),
          // 只有一个点时画不出线。
          decorative(
            dot(rows.length === 1 ? rows : [], { x: "day", y: "value", r: 3, fill: "var(--text)" }),
          ),
          decorative(
            rect(bars, {
              x1: (bar) => bar.day - barWidth / 2,
              x2: (bar) => bar.day + barWidth / 2,
              y1: () => 0,
              y2: (bar) =>
                bar.gain < 0 ? Math.min(bar.gain, -gainPerPixel) : Math.max(bar.gain, gainPerPixel),
              yScale: "gain",
              color: "direction",
              inset: 0,
            }),
          ),
          decorative(
            text(bars.length ? [weekly ? "每周收益" : "每日收益"] : [], {
              x: () => lastDay,
              y: () => 0,
              yScale: "gain",
              dx: 8,
              dy: 1,
              anchor: "start",
              fill: "var(--muted)",
            }),
          ),
          decorative(
            text(dateTicks(firstDay, lastDay, width < 480 ? 3 : 5), {
              x: "day",
              y: () => floor,
              text: "label",
              anchor: (tick) => tick.anchor,
              dy: 11,
              fill: "var(--muted)",
            }),
          ),
          ruleX(marker === null ? [] : [marker], { stroke: "var(--warn)", strokeOpacity: 1 }),
          decorative(
            text(marker === null ? [] : [marker], {
              x: (day) => day,
              y: () => bottom,
              text: () => "此前数据不完整",
              anchor: (day) => (day > lastDay / 2 ? "end" : "start"),
              dx: (day) => (day > lastDay / 2 ? -6 : 6),
              dy: 8,
              fill: "var(--warn)",
            }),
          ),
          crosshair({ x: { stroke: "var(--muted)", strokeOpacity: 1 }, y: false }),
        ],
      };
    },
  });
}

interface ValueChartProps {
  points: readonly ValuePoint[];
  /** 给屏幕阅读器用的名称，如“今年资产与本金走势”。 */
  label: string;
  /** 这一天之前的数据不完整，图上画一条分界线。 */
  incompleteBefore?: string;
}

/** 资产与本金走势，下方是每日收益。悬停或用方向键读数。 */
export function ValueChart(props: ValueChartProps) {
  return (
    <Show
      when={props.points.length > 0}
      fallback={<p class="grid h-73 place-items-center text-muted sm:h-83">还没有走势数据。</p>}
    >
      <Plot points={props.points} label={props.label} incompleteBefore={props.incompleteBefore} />
    </Show>
  );
}

function Plot(props: ValueChartProps) {
  const display = useDisplay();
  const readingAt = (index: number) => {
    const point = props.points[index]!;
    return { ...point, gain: new Decimal(point.value).minus(point.principal).toFixed() };
  };
  const spoken = (index: number) => {
    const { date, value, principal, gain } = readingAt(index);
    const options = { currency: display.currency(), hidden: display.hidden() };
    const incomplete = props.incompleteBefore && date < props.incompleteBefore;
    return [
      formatDate(date),
      `资产 ${formatMoney(value, options)}`,
      `本金 ${formatMoney(principal, options)}`,
      `收益 ${formatMoney(gain, { ...options, signed: true })}`,
      ...(incomplete ? ["数据不完整"] : []),
    ].join("，");
  };
  const definition = createMemo(() =>
    defineValueChart(props.points, props.incompleteBefore, display.hidden()),
  );

  return (
    <TimeChart points={props.points} label={props.label} definition={definition()} spoken={spoken}>
      {(active) => {
        const reading = () => readingAt(active());
        return (
          <>
            <span class="text-muted">{formatDate(reading().date)}</span>
            <span>
              <span class="mr-1.5 inline-block w-3.5 border-t-2 border-text align-middle" />
              资产 <Money value={reading().value} />
            </span>
            <span>
              <span class="mr-1.5 inline-block w-3.5 border-t-2 border-dashed border-line-strong align-middle" />
              本金 <Money value={reading().principal} />
            </span>
            <span class={toneClass[directionOf(reading().gain, 0)]}>
              收益 <Money value={reading().gain} signed />
            </span>
          </>
        );
      }}
    </TimeChart>
  );
}
