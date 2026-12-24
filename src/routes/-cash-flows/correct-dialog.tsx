import { useRouter } from "@tanstack/solid-router";
import { createSignal, untrack } from "solid-js";
import { type Flow, correctFlow } from "~/server/portfolio/functions";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { formatDate } from "~/ui/format";
import { Select } from "~/ui/select";
import { FormError } from "../-sources/connect-dialog";
import { createSubmit } from "../-sources/submit";

type Category = Flow["category"];

export const categoryLabel = (category: Category, outgoing: boolean) =>
  ({
    transfer: outgoing ? "取出" : "投入",
    income: outgoing ? "亏损" : "收益",
    existing: "已有资产",
  })[category];

const explanations: Record<Category, string> = {
  transfer: "你投进投资账户的钱，或者取出来的钱。",
  income: "空投、分红、奖励，或者手续费等损失。",
  existing: "本来就有的资产，例如从别的钱包转来的。不算投入，也不算收益。",
};

/** 更正自动识别的记录属于哪一类。 */
export function CorrectDialog(props: { flow: Flow; onClose: () => void }) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [category, setCategory] = createSignal<Category>(untrack(() => props.flow.category));
  const options = () =>
    (["transfer", "income", "existing"] as const)
      // 接入时的持仓没有之前的数据可以比较，不能算收益。
      .filter((value) => value !== "income" || props.flow.source !== "initial")
      .map((value) => ({ value, label: categoryLabel(value, props.flow.outgoing) }));
  const save = async () => {
    const { target } = props.flow;
    if ("contribution" in target) return;
    if (!(await submit(() => correctFlow({ data: { target, category: category() } })))) return;
    props.onClose();
    await router.invalidate();
  };
  return (
    <Dialog
      open
      onClose={props.onClose}
      title="更正记录"
      description={`${props.flow.place}，${formatDate(props.flow.date)}`}
    >
      <form
        class="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Select
          label="这笔属于"
          options={options()}
          value={category()}
          onChange={setCategory}
          hint={explanations[category()]}
        />
        <p class="text-caption text-muted">
          只是金额不对时，点“录入投入”补上差额，多记的部分选“取出”。
        </p>
        <FormError message={error()} />
        <div>
          <Button variant="primary" type="submit" disabled={pending()}>
            {pending() ? "正在保存…" : "保存"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
