import { For, Show } from "solid-js";
import { directionOf } from "./format";
import { Money } from "./money";

export interface EquationTerm {
  label: string;
  /** 十进制字符串。 */
  value: string;
  /** 这一项前面的符号，第一项没有。不填时按正负决定，负数显示成“− 金额”。 */
  operator?: "+" | "−";
}

/** 一行算式，例如：累计投入 − 累计取出 = 净投入。手机上每项占一行。 */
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
      <span class="text-caption text-muted">{props.term.label}</span>
      <b class="block text-title font-semibold tracking-[-0.01em] sm:text-figure">
        <Money value={props.value} />
      </b>
    </div>
  );
}
