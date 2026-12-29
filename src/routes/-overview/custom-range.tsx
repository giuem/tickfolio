import { For, Show, createSignal } from "solid-js";
import { addDays } from "~/server/calendar";
import { overviewRange, type OverviewRange, isPreset, spanOf } from "~/server/portfolio/ranges";
import { Button } from "~/ui/button";
import { Popover } from "~/ui/popover";
import { TextField } from "~/ui/text-field";
import { checkSpan, formatSpan } from "./ranges";

const clamp = (day: string, first: string, last: string) =>
  day < first ? first : day > last ? last : day;

/** 选以前的某一年，或者任意一段时间。选中后按钮上写出选的时间。 */
export function CustomRange(props: {
  range: OverviewRange;
  available: { first: string; last: string; years: readonly number[] };
  /** 正在看的每一天，第一个是期初。 */
  points: readonly { date: string }[];
  onChange: (range: OverviewRange) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [from, setFrom] = createSignal("");
  const [to, setTo] = createSignal("");
  const [submitted, setSubmitted] = createSignal(false);
  const problem = () =>
    submitted() ? checkSpan({ from: from(), to: to() }, props.available) : undefined;
  const label = () => {
    if (isPreset(props.range)) return "自定义";
    return typeof props.range === "number" ? String(props.range) : formatSpan(spanOf(props.range)!);
  };
  /** 打开时填上正在看的时间，方便在它的基础上改。 */
  const reset = () => {
    const { first, last } = props.available;
    const start = props.points[0]?.date ?? first;
    const span = spanOf(props.range) ?? {
      from: props.range === "all" ? first : addDays(start, 1),
      to: last,
    };
    setFrom(clamp(span.from, first, last));
    setTo(clamp(span.to, first, last));
    setSubmitted(false);
  };
  const choose = (range: OverviewRange) => {
    setOpen(false);
    props.onChange(range);
  };
  return (
    <div
      data-selected={isPreset(props.range) ? undefined : ""}
      class="flex shrink-0 rounded-control border border-line text-control whitespace-nowrap text-muted data-selected:border-accent data-selected:bg-accent-soft data-selected:font-semibold data-selected:text-text"
    >
      <Popover
        label="自定义时间范围"
        align="end"
        open={open()}
        onOpenChange={(next) => {
          if (next) reset();
          setOpen(next);
        }}
        triggerClass="flex items-center gap-1 rounded-control py-1 pr-1.5 pl-2.5 hover:text-text"
        trigger={
          <>
            {label()}
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="2" />
            </svg>
          </>
        }
      >
        <div class="overflow-y-auto p-3">
          <Show when={props.available.years.length > 0}>
            <div role="group" aria-label="按年份" class="mb-3 border-b border-line pb-3">
              <p class="mb-2 text-caption text-muted">按年份</p>
              <div class="grid grid-cols-4 gap-2">
                <For each={props.available.years}>
                  {(year) => (
                    <button
                      type="button"
                      aria-pressed={props.range === year ? "true" : "false"}
                      onClick={() => choose(year)}
                      class="rounded-control border border-line py-1 text-control hover:border-text aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:font-semibold"
                    >
                      {year}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>
          <form
            novalidate
            class="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setSubmitted(true);
              const span = { from: from(), to: to() };
              if (checkSpan(span, props.available)) return;
              choose(overviewRange.parse(`${span.from}..${span.to}`));
            }}
          >
            <TextField
              label="开始日期"
              type="date"
              min={props.available.first}
              max={props.available.last}
              value={from()}
              onChange={setFrom}
              error={problem()?.from}
            />
            <TextField
              label="结束日期"
              type="date"
              min={props.available.first}
              max={props.available.last}
              value={to()}
              onChange={setTo}
              error={problem()?.to}
            />
            <div class="flex justify-end">
              <Button type="submit" variant="primary">
                查看
              </Button>
            </div>
          </form>
        </div>
      </Popover>
    </div>
  );
}
