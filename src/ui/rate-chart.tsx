import { crosshair, defineChart, dot, lineY, ruleX, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { For, Show, createMemo, createSignal } from "solid-js";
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

const COLORS = ["var(--series-4)", "var(--series-2)", "var(--series-3)"];
const colorAt = (index: number) => COLORS[index % COLORS.length]!;

type ColoredLine = RateLine & { color: string };

function defineRateChart(
  points: readonly RatePoint[],
  others: readonly ColoredLine[],
  incompleteBefore: string | undefined,
) {
  const { firstDay, lastDay, rows, lines, bottom, top, ticks } = layoutRateChart(points, others);
  const marker = incompleteBefore ? incompleteDay(firstDay, lastDay, incompleteBefore) : null;

  return defineChart({
    focus: "nearest-x",
    maxFocusDistance: Number.POSITIVE_INFINITY,
    focusRing: false,
    pointer: false,
    keyboard: false,
    chart: ({ width }) => ({
      margin: { top: TOP, right: RIGHT, bottom: DATE_AXIS, left: 0 },
      scales: {
        x: { scale: scaleLinear().domain(lastDay ? [0, lastDay] : [-1, 0]), axis: false },
        y: { scale: scaleLinear().domain([bottom, top]), axis: false },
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
        ruleX(marker === null ? [] : [marker], { stroke: "var(--warn)", strokeOpacity: 1 }),
        crosshair({ x: { stroke: "var(--muted)", strokeOpacity: 1 }, y: false }),
      ],
    }),
  });
}

interface RateChartProps {
  points: readonly RatePoint[];
  others: readonly RateLine[];
  /** 给屏幕阅读器用的名称，如“今年收益率对比”。 */
  label: string;
  /** 这一天之前的数据不完整，图上画一条分界线。 */
  incompleteBefore?: string;
}

/** 自己的收益率和几个指数的对比。点图例可以隐藏或显示一条线。 */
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
  const [hidden, setHidden] = createSignal<readonly string[]>([]);
  const isShown = (line: RateLine) => !hidden().includes(line.symbol);
  const toggle = ({ symbol }: RateLine) =>
    setHidden((symbols) =>
      symbols.includes(symbol) ? symbols.filter((other) => other !== symbol) : [...symbols, symbol],
    );
  const lines = createMemo(() =>
    props.others.map((line, index) => ({ ...line, color: colorAt(index) })),
  );
  const shown = () => lines().filter(isShown);
  const definition = createMemo(() =>
    defineRateChart(props.points, shown(), props.incompleteBefore),
  );
  const spoken = (index: number) => {
    const { date, rate } = props.points[index]!;
    const read = (value: string) => formatPercent(value, { digits: 2, signed: true });
    const incomplete = props.incompleteBefore && date < props.incompleteBefore;
    return [
      formatDate(date),
      `我的收益率 ${read(rate)}`,
      ...shown().map(({ name, rates }) => `${name} ${read(rates[index]!)}`),
      ...(incomplete ? ["数据不完整"] : []),
    ].join("，");
  };

  return (
    <TimeChart points={props.points} label={props.label} definition={definition()} spoken={spoken}>
      {(active) => (
        <>
          <span class="text-muted">{formatDate(props.points[active()]!.date)}</span>
          <span>
            <span class="mr-1.5 inline-block w-3.5 border-t-2 border-text align-middle" />
            我的收益率 <Percent value={props.points[active()]!.rate} signed colored />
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
        </>
      )}
    </TimeChart>
  );
}
