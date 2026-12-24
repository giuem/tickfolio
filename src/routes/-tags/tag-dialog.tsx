import { useRouter } from "@tanstack/solid-router";
import { Show, createSignal, untrack } from "solid-js";
import { removeTag, submitTag } from "~/server/portfolio/functions";
import { nextColor, TAG_COLORS } from "~/server/portfolio/tag-colors";
import { DOT } from "~/ui/tag-icons";
import { cleanTagName, lineageOf, TAG_NAME_MAX, type TagStyle } from "~/ui/tag-tree";
import type { Tag } from "~/server/portfolio/tags";
import { Button } from "~/ui/button";
import { ColorPicker } from "~/ui/color-picker";
import { Dialog } from "~/ui/dialog";
import { IconPicker } from "~/ui/icon-picker";
import { TextField } from "~/ui/text-field";
import { FormError } from "../-sources/connect-dialog";
import { createSubmit } from "../-sources/submit";

/** 新建标签，或者修改名称、图标、颜色和描述。包含哪些账户在数据源列表里选。 */
export function TagDialog(props: {
  /** 为空表示新建。 */
  tag: Tag | undefined;
  tags: Tag[];
  onClose: () => void;
}) {
  const router = useRouter();
  const { pending, error, submit } = createSubmit();
  const initial = untrack(() => ({
    name: props.tag?.name ?? "",
    description: props.tag?.description ?? "",
    color: props.tag?.own.color ?? null,
    icon: props.tag?.own.icon ?? null,
    /** 没有上级、也没有选颜色时用这个。 */
    fallback: { color: nextColor(props.tags.map(({ own }) => own.color)), icon: DOT },
  }));
  const [name, setName] = createSignal(initial.name);
  const [color, setColor] = createSignal(initial.color);
  const [icon, setIcon] = createSignal(initial.icon);
  /** 按现在填的名称，上级的颜色和图标。没有上级时为空。 */
  const above = (): TagStyle | undefined => {
    const ancestors = lineageOf(cleanTagName(name())).slice(0, -1);
    if (ancestors.length === 0) return undefined;
    const nearest = ancestors.findLast((ancestor) =>
      props.tags.some((tag) => tag.name === ancestor),
    );
    // 还没有的上级会自动新建。
    return props.tags.find((tag) => tag.name === nearest) ?? initial.fallback;
  };
  /** 最上级必须有自己的颜色。 */
  const ownColor = () => color() ?? (above() ? null : initial.fallback.color);
  const [description, setDescription] = createSignal(initial.description);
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
      description={props.tag ? undefined : "建好后，在数据源列表里点账户名称下的标签来选择。"}
    >
      <form
        class="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void apply(() =>
            submitTag({
              data: {
                id: props.tag?.id,
                name: name(),
                color: ownColor(),
                icon: icon(),
                description: description(),
              },
            }),
          );
        }}
      >
        <TextField
          label="名称"
          value={name()}
          onChange={setName}
          placeholder="例如 加密货币、美股"
          maxlength={TAG_NAME_MAX}
          hint={
            (props.tag?.tagIds.length ?? 1) > 1
              ? "用 / 分级。改名后，下级标签会一起改。"
              : "用 / 分级，例如“加密货币/DeFi”。没有的上级会自动新建，图标和颜色默认跟随上级。"
          }
          required
        />
        <IconPicker
          label="图标"
          value={icon()}
          inherited={above()?.icon}
          color={ownColor() ?? above()?.color ?? initial.fallback.color}
          onChange={setIcon}
        />
        <ColorPicker
          label="颜色"
          options={TAG_COLORS}
          value={ownColor()}
          inherited={above()?.color}
          onChange={setColor}
        />
        <TextField
          label="描述"
          value={description()}
          onChange={setDescription}
          placeholder="可以不填"
        />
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
