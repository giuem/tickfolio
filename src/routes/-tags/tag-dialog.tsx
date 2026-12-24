import { useRouter } from "@tanstack/solid-router";
import { For, Show, createSignal, untrack } from "solid-js";
import { removeTag, submitTag } from "~/server/portfolio/functions";
import type { Tag } from "~/server/portfolio/tags";
import { Button } from "~/ui/button";
import { Checkbox } from "~/ui/checkbox";
import { Dialog } from "~/ui/dialog";
import { TextField } from "~/ui/text-field";
import { FormError } from "../-sources/connect-panel";
import { createSubmit } from "../-sources/submit";

/** 新建标签，或者修改名称和包含的账户。 */
export function TagDialog(props: {
  /** 为空表示新建。 */
  tag: Tag | undefined;
  accounts: { id: number; name: string }[];
  onClose: () => void;
}) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const [name, setName] = createSignal(untrack(() => props.tag?.name ?? ""));
  const [members, setMembers] = createSignal<number[]>(untrack(() => props.tag?.accountIds ?? []));
  const toggle = (id: number, checked: boolean) =>
    setMembers((current) =>
      checked ? [...current, id] : current.filter((member) => member !== id),
    );
  const apply = async (action: () => Promise<{ error?: string }>) => {
    if (!(await submit(action))) return;
    props.onClose();
    await router.invalidate();
  };
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={props.tag ? `修改“${props.tag.name}”` : "新建标签"}
      description="一个账户可以有几个标签。"
    >
      <form
        class="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void apply(() =>
            submitTag({ data: { id: props.tag?.id, name: name(), accountIds: members() } }),
          );
        }}
      >
        <TextField
          label="名称"
          value={name()}
          onChange={setName}
          placeholder="例如 加密货币、美股"
          required
        />
        <fieldset>
          <legend class="font-medium">包含的账户</legend>
          <For
            each={props.accounts}
            fallback={<p class="text-muted">还没有账户，可以以后再选。</p>}
          >
            {(account) => (
              <Checkbox
                label={account.name}
                checked={members().includes(account.id)}
                onChange={(checked) => toggle(account.id, checked)}
              />
            )}
          </For>
        </fieldset>
        <FormError message={error()} />
        <div class="flex justify-between gap-2">
          <Button variant="primary" type="submit" disabled={pending()}>
            保存
          </Button>
          <Show when={props.tag}>
            {(tag) => (
              <Button
                disabled={pending()}
                onClick={() => apply(() => removeTag({ data: { id: tag().id } }))}
              >
                删除标签
              </Button>
            )}
          </Show>
        </div>
      </form>
    </Dialog>
  );
}
