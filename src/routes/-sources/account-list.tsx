import { For, Show, createSignal } from "solid-js";
import { type AccountItem, addItems, parseItems } from "./account-items";

interface Options {
  /** 例如“钱包地址”。 */
  label: string;
  pattern: string;
  baseName: string;
  /** 已有账户的名称。 */
  names: readonly string[];
}

/** 一次添加几个账户时，列表和输入框的状态。 */
export function createAccountItems(options: () => Options | undefined) {
  const [items, setItems] = createSignal<AccountItem[]>([]);
  const [draft, setDraft] = createSignal("");
  const [error, setError] = createSignal<string>();

  /** 把文字里的内容加进列表，认不出的留在输入框里。返回加入后的列表。 */
  const add = (text: string) => {
    const { label, pattern, baseName, names } = options()!;
    const { values, rest } = parseItems(text, pattern);
    const next = addItems(items(), values, { baseName, names });
    setItems(next);
    setDraft(rest);
    if (rest) setError(`有内容不是有效的${label}，请修改后按回车。`);
    else if (values.length > next.length - items().length) setError("重复的只保留一个。");
    else setError(undefined);
    return { items: next, isComplete: rest === "" };
  };
  /** 提交前调用。还有没填好的内容时返回 undefined。 */
  const finish = () => {
    const { items: next, isComplete } = add(draft());
    if (isComplete && next.length === 0) setError(`请填写${options()!.label}。`);
    return isComplete && next.length > 0 ? next : undefined;
  };
  const type = (text: string) => {
    setDraft(text);
    setError(undefined);
  };
  const rename = (value: string, name: string) =>
    setItems((current) => current.map((item) => (item.value === value ? { ...item, name } : item)));
  const remove = (value: string) =>
    setItems((current) => current.filter((item) => item.value !== value));

  return { options, items, setItems, draft, error, add, finish, type, rename, remove };
}

const INPUT = "account-items";

/** 一行一个账户的输入框。输入后按回车加一行，每行可以改名称。 */
export function AccountList(props: {
  state: ReturnType<typeof createAccountItems>;
  label: string;
  placeholder?: string;
}) {
  let input: HTMLInputElement | undefined;
  const { state } = props;
  return (
    <div class="grid gap-1">
      <label for={INPUT} class="font-medium">
        {props.label}
      </label>
      <div class="max-h-80 overflow-y-auto rounded-control border border-line-strong bg-surface focus-within:border-accent">
        <ul class="empty:hidden" aria-label={`准备添加的${props.label}`}>
          <For each={state.items()} keyed={(item) => item.value}>
            {(item) => (
              <li class="border-b border-line px-2.5 py-2">
                <div class="flex items-center gap-3">
                  <input
                    aria-label={`${item().value}的名称`}
                    value={item().name}
                    onInput={(event) => state.rename(item().value, event.currentTarget.value)}
                    onKeyDown={(event) => {
                      // 改完名称按回车时接着填下一个，不要提交。
                      if (event.key !== "Enter" || event.isComposing) return;
                      event.preventDefault();
                      input?.focus();
                    }}
                    required
                    maxlength={50}
                    autocomplete="off"
                    class="min-w-0 flex-1 rounded-sm bg-transparent"
                  />
                  <button
                    type="button"
                    aria-label={`去掉${item().name}`}
                    class="grid size-6 shrink-0 place-items-center rounded-control text-muted hover:bg-sunken hover:text-text"
                    onClick={() => {
                      state.remove(item().value);
                      input?.focus();
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                      <path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2" />
                    </svg>
                  </button>
                </div>
                <p class="text-caption break-all text-muted">{item().value}</p>
                <Show when={item().error}>
                  <p class="text-caption text-warn">{item().error}</p>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <input
          ref={(element) => {
            input = element;
          }}
          id={INPUT}
          value={state.draft()}
          placeholder={state.items().length > 0 ? "继续添加" : props.placeholder}
          aria-describedby={`${INPUT}-hint`}
          aria-invalid={state.error() ? "true" : undefined}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          class="w-full bg-transparent px-2.5 py-2 outline-none placeholder:text-muted"
          onInput={(event) => state.type(event.currentTarget.value)}
          onKeyDown={(event) => {
            // 输入框是空的时候，回车照常提交表单。
            if (event.key !== "Enter" || event.isComposing || !state.draft().trim()) return;
            event.preventDefault();
            state.add(state.draft());
          }}
          onPaste={(event) => {
            // 单行输入框会去掉换行，所以直接读剪贴板。
            const text = event.clipboardData?.getData("text") ?? "";
            if (parseItems(text, state.options()!.pattern).values.length === 0) return;
            event.preventDefault();
            state.add(`${state.draft()} ${text}`);
          }}
          onBlur={() => {
            if (state.draft().trim()) state.add(state.draft());
          }}
        />
      </div>
      <p
        id={`${INPUT}-hint`}
        role="status"
        class={["text-caption", state.error() ? "text-warn" : "text-muted"]}
      >
        {state.error() ?? `输入后按回车，也可以一次粘贴多个。每个${props.label}建一个账户。`}
      </p>
    </div>
  );
}
