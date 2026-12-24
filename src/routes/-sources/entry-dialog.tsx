import { useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal, onCleanup, untrack } from "solid-js";
import {
  type ManualAccount,
  type ManualHoldingView,
  saveEntry,
  searchAssets,
} from "~/server/accounts/functions";
import type { InstrumentRef } from "~/server/providers/types";
import { Button } from "~/ui/button";
import { Dialog } from "~/ui/dialog";
import { formatNumber } from "~/ui/format";
import { Segmented } from "~/ui/segmented";
import { Select } from "~/ui/select";
import { TextField } from "~/ui/text-field";
import { FormError } from "./connect-dialog";
import { assetDetail, assetKey } from "./labels";
import { createSubmit } from "./submit";

/** 添加资产，或者修改已有资产的数量。 */
export function EntryDialog(props: {
  account: ManualAccount;
  /** 要修改的资产。为空表示添加。 */
  holding: ManualHoldingView | undefined;
  onClose: () => void;
}) {
  const [picked, setPicked] = createSignal<InstrumentRef | "custom" | undefined>(
    untrack(() => props.holding?.instrument),
  );
  const existing = () => {
    const ref = picked();
    if (!ref || ref === "custom") return undefined;
    return props.account.holdings.find((row) => assetKey(row.instrument) === assetKey(ref));
  };
  const title = () => {
    const ref = picked();
    if (!ref) return "添加资产";
    return ref === "custom" ? "自定义资产" : ref.name;
  };
  const detail = () => {
    const ref = picked();
    return ref && ref !== "custom" ? assetDetail(ref) : undefined;
  };
  return (
    <Dialog open onClose={props.onClose} title={title()} description={detail()}>
      <Show when={picked()} fallback={<AssetSearch onPick={setPicked} />} keyed>
        {(ref) => (
          <EntryForm
            account={props.account}
            instrument={ref === "custom" ? undefined : ref}
            holding={existing()}
            onClose={props.onClose}
          />
        )}
      </Show>
    </Dialog>
  );
}

const SEARCH_DELAY = 300;

type Found = Awaited<ReturnType<typeof searchAssets>>;

function AssetSearch(props: { onPick: (ref: InstrumentRef | "custom") => void }) {
  const [query, setQuery] = createSignal("");
  const [found, setFound] = createSignal<Found>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  onCleanup(() => {
    clearTimeout(timer);
    latest += 1;
  });

  const search = (text: string) => {
    setQuery(text);
    setFound(undefined);
    clearTimeout(timer);
    // 先输入的可能后返回，只用最后一次的结果。
    const current = ++latest;
    if (!text.trim()) return;
    timer = setTimeout(async () => {
      const result = await searchAssets({ data: { query: text } }).catch(() => ({
        results: [],
        problem: "暂时搜索不了，请稍后再试。",
      }));
      if (current === latest) setFound(result);
    }, SEARCH_DELAY);
  };

  const status = () => {
    if (!query().trim()) return "支持 A 股、港股、美股、场外基金、加密货币和现金。";
    const result = found();
    if (!result) return "正在搜索…";
    return result.problem ?? (result.results.length === 0 ? "没有找到。" : undefined);
  };

  return (
    <div class="grid gap-3">
      <TextField
        label="代码或名称"
        value={query()}
        onChange={search}
        placeholder="例如 600519、腾讯、人民币"
      />
      <Show when={status()}>
        <p role="status" class="text-muted">
          {status()}
        </p>
      </Show>
      <ul class="grid gap-1 empty:hidden">
        <For each={found()?.results ?? []}>
          {(ref) => (
            <li>
              <button
                type="button"
                class="w-full rounded-control px-3 py-2 text-left hover:bg-accent-soft"
                onClick={() => props.onPick(ref)}
              >
                {ref.name}
                <span class="ml-2 text-caption text-muted">{assetDetail(ref)}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
      <div>
        <Button variant="text" onClick={() => props.onPick("custom")}>
          找不到？自定义资产
        </Button>
      </div>
    </div>
  );
}

const modes = [
  { value: "quantity", label: "数量和单价" },
  { value: "amount", label: "只填总金额" },
] as const;
type Mode = (typeof modes)[number]["value"];

const currencies = [
  { value: "CNY", label: "人民币" },
  { value: "USD", label: "美元" },
  { value: "HKD", label: "港元" },
];

function EntryForm(props: {
  account: ManualAccount;
  /** 为空表示自定义资产。 */
  instrument: InstrumentRef | undefined;
  /** 已经持有的数量和单价。 */
  holding: ManualHoldingView | undefined;
  onClose: () => void;
}) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const initial = untrack(() => ({
    held: props.holding?.held,
    price: props.holding?.price?.value ?? "",
    day: props.account.today,
    currency: props.instrument?.currency ?? "CNY",
  }));
  const held = initial.held;
  const [name, setName] = createSignal("");
  const [currency, setCurrency] = createSignal(initial.currency);
  const [mode, setMode] = createSignal<Mode>(held?.mode ?? "quantity");
  const [value, setValue] = createSignal(held?.value ?? "");
  const [price, setPrice] = createSignal(initial.price);
  const [day, setDay] = createSignal(initial.day);

  /** 没有行情的资产要自己填单价，或者只填总金额。 */
  const isPriced = () => props.instrument !== undefined && props.instrument.kind !== "other";
  const isCash = () => props.instrument?.kind === "cash";
  const valueLabel = () => {
    if (isCash()) return `金额（${currency()}）`;
    return mode() === "quantity" ? "持有数量" : `总金额（${currency()}）`;
  };
  const holdingHint = () => {
    if (!props.holding) return undefined;
    const now = held ? `现在是 ${formatNumber(held.value)}。` : "";
    return `${now}填新的总数，不是增减的部分。填 0 表示不再持有。`;
  };

  const save = async () => {
    const title = name().trim();
    const instrument = props.instrument ?? {
      kind: "other" as const,
      symbol: title,
      name: title,
      currency: currency(),
    };
    const saved = await submit(() =>
      saveEntry({
        data: {
          accountId: props.account.id,
          instrument,
          day: day(),
          mode: mode(),
          value: value(),
          price: !isPriced() && mode() === "quantity" ? price() : undefined,
        },
      }),
    );
    if (!saved) return;
    props.onClose();
    await router.invalidate();
  };

  return (
    <form
      class="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Show when={!props.instrument}>
        <TextField
          label="名称"
          value={name()}
          onChange={setName}
          placeholder="例如 银行理财"
          required
        />
        <Select label="货币" options={currencies} value={currency()} onChange={setCurrency} />
      </Show>
      <Show when={!isPriced()}>
        <div class="grid gap-1">
          <div>
            <Segmented label="填写方式" options={modes} value={mode()} onChange={setMode} />
          </div>
          <Show when={mode() === "amount"}>
            <p class="text-caption text-muted">
              只有总金额时，分不清涨跌和增减。金额变化先当作已有资产，不算投入也不算收益，可以在出入金页更正。
            </p>
          </Show>
        </div>
      </Show>
      <TextField
        label={valueLabel()}
        inputmode="decimal"
        value={value()}
        onChange={setValue}
        hint={holdingHint()}
        required
      />
      <Show when={!isPriced() && mode() === "quantity"}>
        <TextField
          label={`单价（${currency()}）`}
          inputmode="decimal"
          value={price()}
          onChange={setPrice}
          hint="从所选日期起一直用这个单价，直到下次修改。"
          required
        />
      </Show>
      <TextField
        label="从哪天开始"
        type="date"
        value={day()}
        onChange={setDay}
        max={props.account.today}
        hint="以前的变化可以选当时的日期补录，这一天之前的记录不变。"
        required
      />
      <FormError message={error()} />
      <div class="flex justify-end">
        <Button variant="primary" type="submit" disabled={pending()}>
          {pending() ? "正在保存…" : "保存"}
        </Button>
      </div>
    </form>
  );
}
