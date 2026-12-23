import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { directionOf } from "./format";
import { Money } from "./money";
import { toneClass } from "./tone";

export interface EquationTerm {
  label: string;
  /** 十进制字符串。 */
  value: string;
  /** 这一项前面的符号，第一项没有。不填时按正负决定，负数显示成“− 金额”。 */
  operator?: "+" | "−";
  /** 跟在名称后面，例如收益率。 */
  detail?: JSX.Element;
  /** 按涨跌上色。 */
  colored?: boolean;
}

/** 一行算式，例如：期初 + 净入金 + 收益 = 当前。手机上每项占一行。 */
export function Equation(props: { terms: readonly EquationTerm[]; result: EquationTerm }) {
  const operatorOf = ({ operator, value }: EquationTerm) =>
    operator ?? (directionOf(value, 0) === "loss" ? "−" : "+");
  return (
    <div class="mt-6 mb-4 grid grid-cols-[1rem_1fr] items-center gap-x-3 gap-y-1.5 border-y border-line py-3 sm:flex">
      <For each={props.terms} keyed={false}>
        {(term, index) => (
          <>
            <Show when={index > 0}>
              <Operator>{operatorOf(term())}</Operator>
            </Show>
            <Term term={term()} value={index > 0 ? term().value.replace("-", "") : term().value} />
          </>
        )}
      </For>
      <Operator>=</Operator>
      <Term term={props.result} value={props.result.value} />
    </div>
  );
}

function Operator(props: { children: string }) {
  return <span class="text-center text-xl text-line-strong">{props.children}</span>;
}

function Term(props: { term: EquationTerm; value: string }) {
  return (
    <div class="col-start-2 flex items-baseline justify-between gap-2 sm:block sm:flex-1">
      <span class="text-caption text-muted">
        {props.term.label} {props.term.detail}
      </span>
      <b
        class={[
          "block text-title font-semibold tracking-[-0.01em] sm:text-figure",
          props.term.colored && toneClass[directionOf(props.term.value, 0)],
        ]}
      >
        <Money value={props.value} />
      </b>
    </div>
  );
}
