import type { JSX } from "@solidjs/web";
import { crosshair, defineChart, dot, lineY, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import type { Decimal } from "decimal.js";
import { Show, createMemo } from "solid-js";
import { formatDate } from "./format";
import { type LineMarker, type LinePoint, layoutLineChart } from "./line-chart-data";
import { TimeChart } from "./time-chart";
import { dateTicks } from "./value-chart-data";

export type { LineMarker, LinePoint } from "./line-chart-data";

// 像素尺寸。右侧至少和走势图一样宽。
const TOP = 10;
const RIGHT = 58;
const DATE_AXIS = 18;

type AxisLabels = (ticks: readonly Decimal[], span: Decimal) => string[];

function defineLineChart(
  points: readonly LinePoint[],
  markers: readonly LineMarker[],
  axis: AxisLabels,
) {
  const { firstDay, lastDay, rows, marks, bottom, span, ticks } = layoutLineChart(points, markers);
  const top = bottom + span.toNumber();
  const labels = axis(ticks, span);
  const right = Math.max(RIGHT, 8 + Math.max(...labels.map((label) => label.length)) * 7);
  const grid = ticks.map((tick, index) => ({ value: tick.toNumber(), label: labels[index]! }));
  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width }) => ({
      margin: { top: TOP, right, bottom: DATE_AXIS, left: 0 },
      scales: {
        x: { scale: scaleLinear().domain(lastDay ? [0, lastDay] : [-1, 0]), axis: false },
        y: { scale: scaleLinear().domain([bottom, top]), axis: false },
      },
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
        lineY(rows, { x: "day", y: "value", stroke: "var(--text)", strokeWidth: 2 }),
        // 只有一个点时画不出线。
        decorative(
          dot(rows.length === 1 ? rows : [], { x: "day", y: "value", r: 3, fill: "var(--text)" }),
        ),
        // 实心是加仓，空心是减仓。绿色和红色只表示涨跌，所以这里不用。
        decorative(
          dot(
            marks.filter(({ isIncrease }) => isIncrease),
            {
              x: "day",
              y: "value",
              r: 4,
              fill: "var(--accent)",
              stroke: "var(--surface)",
              strokeWidth: 1.5,
            },
          ),
        ),
        decorative(
          dot(
            marks.filter(({ isIncrease }) => !isIncrease),
            {
              x: "day",
              y: "value",
              r: 3.5,
              fill: "var(--surface)",
              stroke: "var(--accent)",
              strokeWidth: 2,
            },
          ),
        ),
        decorative(
          text(dateTicks(firstDay, lastDay, width < 480 ? 3 : 5), {
            x: "day",
            y: () => bottom,
            text: "label",
            anchor: (tick) => tick.anchor,
            dy: 11,
            fill: "var(--muted)",
          }),
        ),
        crosshair({ x: { stroke: "var(--muted)", strokeOpacity: 1 }, y: false }),
      ],
    }),
  });
}

interface LineChartProps {
  points: readonly LinePoint[];
  markers?: readonly LineMarker[];
  /** 给屏幕阅读器用的名称，如“今年价格走势”。 */
  label: string;
  /** 纵轴刻度的文字。 */
  axis: AxisLabels;
  /** 某个数值读出来的文字。 */
  spoken: (value: string) => string;
  /** 图表上方显示的数值。 */
  children: (value: () => string) => JSX.Element;
}

/** 一条随时间变化的线，可以标出加仓和减仓的日子。 */
export function LineChart(props: LineChartProps) {
  return (
    <Show
      when={props.points.length > 0}
      fallback={<p class="grid h-55 place-items-center text-muted">还没有走势数据。</p>}
    >
      <Plot {...props} />
    </Show>
  );
}

function Plot(props: LineChartProps) {
  const definition = createMemo(() =>
    defineLineChart(props.points, props.markers ?? [], props.axis),
  );
  return (
    <TimeChart
      points={props.points}
      label={props.label}
      definition={definition()}
      spoken={(index) => {
        const { date, value } = props.points[index]!;
        return `${formatDate(date)}，${props.spoken(value)}`;
      }}
    >
      {(active) => (
        <>
          <span class="text-muted">{formatDate(props.points[active()]!.date)}</span>
          {props.children(() => props.points[active()]!.value)}
        </>
      )}
    </TimeChart>
  );
}
