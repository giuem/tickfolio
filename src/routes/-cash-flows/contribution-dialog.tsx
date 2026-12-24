import { useRouter } from "@tanstack/solid-router";
import { Show, createSignal, untrack } from "solid-js";
import { CONTRIBUTION_CURRENCIES, type ContributionCurrency } from "~/server/portfolio/currencies";
import {
  type Flow,
  type Targets,
  deleteContribution,
  saveContribution,
} from "~/server/portfolio/functions";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { formatDate } from "~/ui/format";
import { Segmented } from "~/ui/segmented";
import { Select } from "~/ui/select";
import { TextField } from "~/ui/text-field";
import { FormError } from "../-sources/connect-panel";
import { createSubmit } from "../-sources/submit";

const directions = [
  { value: "in", label: "投入" },
  { value: "out", label: "取出" },
] as const;
const periods = [
  { value: "past", label: "接入以前" },
  { value: "later", label: "接入以后" },
] as const;
const currencyNames: Record<ContributionCurrency, string> = {
  CNY: "人民币",
  USD: "美元",
  HKD: "港元",
  USDT: "USDT",
};
const currencies = CONTRIBUTION_CURRENCIES.map((value) => ({ value, label: currencyNames[value] }));

/** 录入投进投资账户的钱，或者修改以前录入的。 */
export function ContributionDialog(props: {
  /** 为空表示新录入一笔。 */
  flow: Flow | undefined;
  targets: Targets;
  /** 正在按这个标签筛选时，默认录在它上面。 */
  tag: number | undefined;
  today: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { pending, slow, error, submit } = createSubmit();
  const options = () => [
    ...props.targets.tags.map((tag) => ({ ...tag, value: `tag/${tag.id}`, label: tag.name })),
    ...props.targets.accounts.map((account) => ({
      ...account,
      value: `account/${account.id}`,
      label: `只算 ${account.name}`,
    })),
  ];
  const initial = untrack(() => {
    const entry = props.flow?.entry;
    const target = entry
      ? entry.tagId === null
        ? `account/${entry.accountId}`
        : `tag/${entry.tagId}`
      : props.tag
        ? `tag/${props.tag}`
        : (options()[0]?.value ?? "");
    return {
      target,
      amount: entry?.amount.replace("-", "") ?? "",
      currency: (entry?.currency ?? "CNY") as ContributionCurrency,
      direction: entry?.amount.startsWith("-") ? ("out" as const) : ("in" as const),
      date: props.flow?.date ?? props.today,
      coversPast: entry?.coversPast ?? true,
      note: props.flow?.note ?? "",
    };
  });
  const [direction, setDirection] = createSignal<"in" | "out">(initial.direction);
  const [amount, setAmount] = createSignal(initial.amount);
  const [currency, setCurrency] = createSignal<ContributionCurrency>(initial.currency);
  const [target, setTarget] = createSignal(initial.target);
  const [date, setDate] = createSignal(initial.date);
  const [coversPast, setCoversPast] = createSignal(initial.coversPast);
  const [note, setNote] = createSignal(initial.note);

  const since = () => options().find(({ value }) => value === target())?.since;
  const isAfterStart = () => {
    const start = since();
    return start !== undefined && date() >= start;
  };
  const apply = async (action: () => Promise<{ error?: string } | void>) => {
    if (!(await submit(action))) return;
    props.onClose();
    await router.invalidate();
  };
  const save = () => {
    const [kind, id] = target().split("/");
    return saveContribution({
      data: {
        id: props.flow?.entry?.id,
        date: date(),
        direction: direction(),
        amount: amount(),
        currency: currency(),
        target:
          kind === "tag"
            ? { tagId: Number(id), accountId: null }
            : { tagId: null, accountId: Number(id) },
        coversPast: !isAfterStart() || coversPast(),
        note: note(),
      },
    });
  };

  return (
    <Dialog
      open
      onClose={props.onClose}
      title={props.flow ? "修改投入" : "录入投入"}
      description="你投进投资账户的钱，或者从里面取出的钱。可以只录一笔总数，也可以按时间分几笔。"
    >
      <form
        class="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void apply(save);
        }}
      >
        <div>
          <Segmented
            label="方向"
            options={directions}
            value={direction()}
            onChange={setDirection}
          />
        </div>
        <TextField
          label="金额"
          inputmode="decimal"
          value={amount()}
          onChange={setAmount}
          required
        />
        <Select label="货币" options={currencies} value={currency()} onChange={setCurrency} />
        <Select
          label="算在哪里"
          options={options()}
          value={target()}
          onChange={setTarget}
          hint="选标签时，只算在这个标签上。选账户时，它的每个标签都会算上。标签在数据源页新建。"
        />
        <TextField
          label="日期"
          type="date"
          value={date()}
          onChange={setDate}
          max={props.today}
          hint="按这一天的汇率换算成其他货币。"
          required
        />
        <Show when={since()}>
          {(start) => (
            <Show
              when={isAfterStart()}
              fallback={
                <p class="text-caption text-muted">
                  {formatDate(start())}起的充值和提现会自动识别，不用再录。
                </p>
              }
            >
              <Select
                label="这笔钱是什么时候投的"
                options={periods}
                value={coversPast() ? "past" : "later"}
                onChange={(value) => setCoversPast(value === "past")}
                hint={
                  coversPast()
                    ? "作为接入以前的投入总数。"
                    : `${formatDate(start())}起的充值和提现会自动识别，只补录没有识别到的，否则会算两次。`
                }
              />
            </Show>
          )}
        </Show>
        <TextField label="备注" value={note()} onChange={setNote} placeholder="可以不填" />
        <FormError message={error()} />
        <Show when={slow()}>
          <p class="text-muted">正在取当时的汇率…</p>
        </Show>
        <div class="flex justify-between gap-2">
          <Button variant="primary" type="submit" disabled={pending() || !target()}>
            {pending() ? "正在保存…" : "保存"}
          </Button>
          <Show when={props.flow?.entry}>
            {(entry) => (
              <Button
                disabled={pending()}
                onClick={() => apply(() => deleteContribution({ data: { id: entry().id } }))}
              >
                删除
              </Button>
            )}
          </Show>
        </div>
      </form>
    </Dialog>
  );
}
