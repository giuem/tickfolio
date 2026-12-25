import type { ChartHost, DomChartDefinition } from "@tanstack/charts";
import { mountChart } from "@tanstack/charts/dom";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";

const heights = {
  short: "h-45 sm:h-55",
  normal: "h-65 sm:h-75",
  tall: "h-80 sm:h-95",
};

/**
 * 横轴是日期的图表，悬停或用方向键读数。
 * 图上可以选中的点要和 points 逐个对应，其余的线和文字用 decorative 包起来。
 */
export function TimeChart<TDatum, TPoint>(props: {
  points: readonly TPoint[];
  /** 给屏幕阅读器用的名称，如“今年资产与本金走势”。 */
  label: string;
  definition: DomChartDefinition<TDatum, number, number>;
  /** 选中某一天时读出的文字。 */
  spoken: (index: number) => string;
  size?: keyof typeof heights;
  /** 图表上方的读数，active 是选中的是第几个点。 */
  children: (active: () => number) => JSX.Element;
}) {
  const points = createMemo(() => props.points);
  let container!: HTMLDivElement;
  let host: ChartHost<TDatum, number, number> | undefined;

  // 没有选中时显示最后一天。选中的点属于旧数据时作废，切换时间范围后重新从最后一天开始。
  const [selection, setSelection] = createSignal<{
    points: readonly TPoint[];
    index: number;
  } | null>(null);
  const selected = () => {
    const current = selection();
    return current?.points === points() ? current.index : null;
  };
  const select = (index: number) => setSelection({ points: points(), index });
  const active = () => selected() ?? points().length - 1;

  const options = createMemo(() => ({ definition: props.definition, ariaLabel: props.label }));
  createEffect(options, (next) => {
    if (host) host.update(next);
    else host = mountChart(container, next);
  });
  createEffect(
    () => ({ index: selected(), options: options() }),
    ({ index }) => {
      if (!host) return;
      const point = index === null ? null : host.getScene().points[index];
      host.interaction.setControlledFocus(point ?? null);
    },
  );
  onSettled(() => () => host?.destroy());

  const onKeyDown = (event: KeyboardEvent) => {
    const last = points().length - 1;
    const target = {
      ArrowLeft: active() - 1,
      ArrowDown: active() - 1,
      ArrowRight: active() + 1,
      ArrowUp: active() + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(Math.max(0, Math.min(last, target)));
  };

  return (
    <div>
      <div class="flex min-h-5.5 flex-wrap gap-x-4 gap-y-2 text-control">
        {props.children(active)}
      </div>
      <div
        role="slider"
        tabindex="0"
        aria-label={props.label}
        aria-valuemin={0}
        aria-valuemax={points().length - 1}
        aria-valuenow={active()}
        aria-valuetext={props.spoken(active())}
        class={["mt-2 touch-pan-y rounded-sm text-chart", heights[props.size ?? "normal"]]}
        onKeyDown={onKeyDown}
        onBlur={() => setSelection(null)}
        onPointerMove={(event) => {
          const target = host?.interaction.resolvePointer(event.clientX, event.clientY);
          if (target) select(target.point.datumIndex);
        }}
        onPointerLeave={() => setSelection(null)}
      >
        {/* 指针和焦点都由外层处理，SVG 只负责显示。 */}
        <div
          ref={(element) => {
            container = element;
          }}
          aria-hidden="true"
          class="pointer-events-none size-full"
        />
      </div>
    </div>
  );
}
