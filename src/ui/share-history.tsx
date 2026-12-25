import { areaY, crosshair, defineChart, dot, ruleY, text } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { For, Show, createMemo } from "solid-js";
import { formatDate, formatPercent } from "./format";
import { Percent } from "./percent";
import { shareColor } from "./share-bar";
import { type ShareSeries, layoutShareHistory } from "./share-history-data";
import { TimeChart } from "./time-chart";
import { dateTicks } from "./value-chart-data";

export type { ShareSeries } from "./share-history-data";

// 像素尺寸。
const TOP = 6;
const RIGHT = 40;
const DATE_AXIS = 18;
const TICKS = [0, 0.5, 1].map((value) => ({ value, label: `${value * 100}%` }));

function defineShareHistory(days: readonly string[], series: readonly ShareSeries[]) {
  const { firstDay, lastDay, bands } = layoutShareHistory(days, series);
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
        y: { scale: scaleLinear().domain([0, 1]), axis: false },
      },
      marks: [
        ...bands.map((rows, index) =>
          decorative(
            areaY(rows, {
              x: "day",
              y1: "from",
              y2: "to",
              fill: shareColor(index),
              fillOpacity: 0.85,
            }),
          ),
        ),
        ruleY(TICKS, { y: "value", stroke: "var(--line)", strokeOpacity: 1 }),
        decorative(
          text(TICKS, {
            x: () => lastDay,
            y: "value",
            text: "label",
            dx: 8,
            dy: 1,
            anchor: "start",
            fill: "var(--muted)",
          }),
        ),
        // 看不见的点，每天一个，用来选中。
        dot(
          days.map((day) => ({ day: Date.parse(day) / 86_400_000 - firstDay })),
          { x: "day", y: () => 0, r: 0, fill: "none" },
        ),
        decorative(
          text(dateTicks(firstDay, lastDay, width < 360 ? 3 : 4), {
            x: "day",
            y: () => 0,
            text: "label",
            anchor: (tick) => tick.anchor,
            dy: 11,
            fill: "var(--muted)",
          }),
        ),
        crosshair({ x: { stroke: "var(--text)", strokeOpacity: 1 }, y: false }),
      ],
    }),
  });
}

interface ShareHistoryProps {
  days: readonly string[];
  /** 颜色按顺序对应，和 ShareBar 一致。 */
  series: readonly ShareSeries[];
  /** 给屏幕阅读器用的名称，如“今年类别占比变化”。 */
  label: string;
}

/** 各项占总资产的比例怎么随时间变化。 */
export function ShareHistory(props: ShareHistoryProps) {
  // 只有一天时看不出变化。
  return (
    <Show
      when={props.days.length > 1 && props.series.length > 0}
      fallback={<p class="grid h-55 place-items-center text-muted">还没有足够的数据。</p>}
    >
      <Plot {...props} />
    </Show>
  );
}

function Plot(props: ShareHistoryProps) {
  const definition = createMemo(() => defineShareHistory(props.days, props.series));
  const spoken = (index: number) =>
    [
      formatDate(props.days[index]!),
      ...props.series.map(
        ({ label, shares }) => `${label} ${formatPercent(shares[index]!, { digits: 1 })}`,
      ),
    ].join("，");
  return (
    <TimeChart
      points={props.days}
      label={props.label}
      definition={definition()}
      spoken={spoken}
      size="short"
    >
      {(active) => (
        <>
          <span class="w-full text-muted">{formatDate(props.days[active()]!)}</span>
          <For each={props.series} keyed={false}>
            {(item, index) => (
              <span>
                <span
                  aria-hidden="true"
                  class="mr-1.5 inline-block size-2 rounded-xs"
                  style={{ background: shareColor(index) }}
                />
                {item().label}{" "}
                <span class="text-muted">
                  <Percent value={item().shares[active()]!} digits={1} />
                </span>
              </span>
            )}
          </For>
        </>
      )}
    </TimeChart>
  );
}
