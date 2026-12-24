import { useRouter } from "@tanstack/solid-router";
import { createSignal } from "solid-js";
import { type Source, saveSourceTags } from "~/server/accounts/functions";
import { nextColor } from "~/server/portfolio/tag-colors";
import type { Tag } from "~/server/portfolio/tags";
import { TagPicker } from "~/ui/tag-picker";

/** 列表里一个账户的标签，点开就能改，改完马上保存。 */
export function SourceTags(props: { source: Source; tags: Tag[]; onError: () => void }) {
  const router = useRouter();
  const [value, setValue] = createSignal(() =>
    props.tags.filter((tag) => tag.accountIds.includes(props.source.id)).map((tag) => tag.name),
  );
  let saving = Promise.resolve();
  let latest = 0;
  const change = (tags: string[]) => {
    setValue(tags);
    const turn = ++latest;
    const accountId = props.source.id;
    // 连续改几次时按顺序保存，中间的可以跳过。全部保存后再刷新，免得旧数据盖住刚选的。
    saving = saving.then(async () => {
      if (turn !== latest) return;
      try {
        await saveSourceTags({ data: { accountId, tags } });
      } catch {
        props.onError();
      }
      if (turn === latest) await router.invalidate();
    });
  };
  return (
    <TagPicker
      label={`${props.source.name}的标签`}
      options={props.tags}
      value={value()}
      onChange={change}
      nextColor={nextColor}
    />
  );
}
