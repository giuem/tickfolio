import { areaY, crosshair, defineChart, dot, lineY, ruleX, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { For, Show, createMemo } from "solid-js";
import { formatDate, formatPercent } from "./format";
import { Percent } from "./percent";
import { type RatePoint, layoutRateChart } from "./rate-chart-data";
import { TimeChart } from "./time-chart";
import { dateTicks, incompleteDay } from "./value-chart-data";

export type { RatePoint } from "./rate-chart-data";

/** 用来比较的一条线，rates 和 points 逐日对应。 */
export interface RateLine {
  symbol: string;
  name: string;
  rates: readonly string[];
}

// 像素尺寸。右侧和资产走势图一样宽，上下两张图的日期才能对齐。
const TOP = 10;
const RIGHT = 58;
const DATE_AXIS = 18;
/** 下方回撤的高度，以及和收益率之间的空白。 */
const DRAWDOWN = 56;
const GAP = 20;

const COLORS = [2, 3, 5, 6, 4].map((series) => `var(--series-${series})`);
const colorAt = (index: number) => COLORS[index % COLORS.length]!;

type ColoredLine = RateLine & { color: string };

function defineRateChart(
  points: readonly RatePoint[],
  others: readonly ColoredLine[],
  incompleteBefore: string | undefined,
) {
  const { firstDay, lastDay, rows, lines, drawdowns, bottom, top, ticks } = layoutRateChart(
    points,
    others,
  );
  const deepest = Math.min(...drawdowns.map(({ drawdown }) => drawdown));
  const marker = incompleteBefore ? incompleteDay(firstDay, lastDay, incompleteBefore) : null;

  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width, height }) => {
      // 和资产走势图一样共用一块画布，收益率在上方，回撤在下方，指示线贯穿两者。
      const plotHeight = height - TOP - DATE_AXIS;
      const ratePerPixel = (top - bottom) / (plotHeight - DRAWDOWN - GAP);
      const floor = bottom - (DRAWDOWN + GAP) * ratePerPixel;
      const depth = deepest || -0.01;
      const labels = [
        { value: 0, label: "回撤" },
        ...(deepest < 0
          ? [{ value: deepest, label: formatPercent(deepest.toFixed(6), { digits: 1 }) }]
          : []),
      ];
      return {
        margin: { top: TOP, right: RIGHT, bottom: DATE_AXIS, left: 0 },
        scales: {
          x: { scale: scaleLinear().domain(lastDay ? [0, lastDay] : [-1, 0]), axis: false },
          y: { scale: scaleLinear().domain([floor, top]), axis: false },
          drawdown: {
            channel: "y",
            scale: scaleLinear().domain([depth, depth - (plotHeight / DRAWDOWN) * depth]),
            axis: false,
          },
        },
        marks: [
          ruleY(ticks, { y: "value", stroke: "var(--line)", strokeOpacity: 1 }),
          ruleY([0], { stroke: "var(--line-strong)", strokeOpacity: 1 }),
          decorative(
            text(ticks, {
              x: () => lastDay,
              y: "value",
              text: "label",
              dx: 8,
              dy: 1,
              anchor: "start",
              fill: "var(--muted)",
            }),
          ),
          ...lines.map((line, index) =>
            decorative(
              lineY(line, { x: "day", y: "rate", stroke: others[index]!.color, strokeWidth: 1.5 }),
            ),
          ),
          lineY(rows, { x: "day", y: "rate", stroke: "var(--text)", strokeWidth: 2 }),
          // 只有一个点时画不出线。
          decorative(
            dot(rows.length === 1 ? rows : [], { x: "day", y: "rate", r: 3, fill: "var(--text)" }),
          ),
          ruleY([0], { yScale: "drawdown", stroke: "var(--line)", strokeOpacity: 1 }),
          decorative(
            areaY(drawdowns, {
              x: "day",
              y1: 0,
              y2: "drawdown",
              yScale: "drawdown",
              fill: "var(--loss-soft)",
              fillOpacity: 1,
            }),
          ),
          decorative(
            lineY(drawdowns, {
              x: "day",
              y: "drawdown",
              yScale: "drawdown",
              stroke: "var(--loss)",
              strokeWidth: 1,
            }),
          ),
          decorative(
            text(labels, {
              x: () => lastDay,
              y: "value",
              yScale: "drawdown",
              text: "label",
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
          crosshair({ x: { stroke: "var(--muted)", strokeOpacity: 1 }, y: false }),
        ],
      };
    },
  });
}

interface RateChartProps {
  points: readonly RatePoint[];
  others: readonly RateLine[];
  /** 最深的回撤。 */
  maxDrawdown: string;
  /** 显示哪些线，其余的只留下图例。 */
  shown: readonly string[];
  onShownChange: (symbols: string[]) => void;
  /** 给屏幕阅读器用的名称，如“今年收益率对比”。 */
  label: string;
  /** 这一天之前的数据不完整，图上画一条分界线。 */
  incompleteBefore?: string;
}

/** 自己的收益率和几个指数的对比，下方是回撤。点图例可以隐藏或显示一条线。 */
export function RateChart(props: RateChartProps) {
  return (
    <Show
      when={props.points.length > 0}
      fallback={<p class="grid h-73 place-items-center text-muted sm:h-83">还没有收益率数据。</p>}
    >
      <Plot {...props} />
    </Show>
  );
}

function Plot(props: RateChartProps) {
  const isShown = (line: RateLine) => props.shown.includes(line.symbol);
  const toggle = (line: RateLine) =>
    props.onShownChange(
      isShown(line)
        ? props.shown.filter((symbol) => symbol !== line.symbol)
        : [...props.shown, line.symbol],
    );
  const lines = createMemo(() =>
    props.others.map((line, index) => ({ ...line, color: colorAt(index) })),
  );
  const shown = () => lines().filter(isShown);
  const definition = createMemo(() =>
    defineRateChart(props.points, shown(), props.incompleteBefore),
  );
  const spoken = (index: number) => {
    const { date, rate, drawdown } = props.points[index]!;
    const read = (value: string) => formatPercent(value, { digits: 2, signed: true });
    const incomplete = props.incompleteBefore && date < props.incompleteBefore;
    return [
      formatDate(date),
      `我的 TWR ${read(rate)}`,
      ...shown().map(({ name, rates }) => `${name} ${read(rates[index]!)}`),
      `回撤 ${read(drawdown)}`,
      ...(incomplete ? ["数据不完整"] : []),
    ].join("，");
  };

  return (
    <TimeChart
      points={props.points}
      label={props.label}
      definition={definition()}
      spoken={spoken}
      size="tall"
    >
      {(active) => (
        <>
          <span class="text-muted">{formatDate(props.points[active()]!.date)}</span>
          <span>
            <span class="mr-1.5 inline-block w-3.5 border-t-2 border-text align-middle" />
            我的 TWR <Percent value={props.points[active()]!.rate} signed colored />
          </span>
          <For each={lines()} keyed={(line) => line.symbol}>
            {(line) => (
              <button
                type="button"
                aria-pressed={isShown(line()) ? "true" : "false"}
                title={isShown(line()) ? `隐藏${line().name}` : `显示${line().name}`}
                class={["rounded-sm", !isShown(line()) && "opacity-45"]}
                onClick={() => toggle(line())}
              >
                <span
                  class="mr-1.5 inline-block w-3.5 border-t-2 align-middle"
                  style={{ "border-color": line().color }}
                />
                {line().name} <Percent value={line().rates[active()]!} signed colored />
              </button>
            )}
          </For>
          <span>
            回撤 <Percent value={props.points[active()]!.drawdown} colored />
            <span class="text-muted">
              （最大 <Percent value={props.maxDrawdown} />）
            </span>
          </span>
        </>
      )}
    </TimeChart>
  );
}
