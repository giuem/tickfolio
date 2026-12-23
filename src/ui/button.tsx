import { Button as BaseButton } from "@ui-sdk/solid/button";
import type { JSX } from "@solidjs/web";

/** 看起来像按钮的链接也用这些样式。 */
export const buttonVariants = {
  primary:
    "rounded-control border border-accent bg-accent px-3.5 py-1.5 text-control font-semibold text-on-accent not-data-disabled:hover:brightness-108",
  secondary:
    "rounded-control border border-line-strong px-3.5 py-1.5 text-control not-data-disabled:hover:border-text",
  text: "rounded-sm text-left text-accent not-data-disabled:hover:underline",
};

export function Button(props: {
  /** 默认 secondary。 */
  variant?: keyof typeof buttonVariants;
  type?: "button" | "submit";
  disabled?: boolean;
  /** 返回 Promise 时，按钮在完成前不能再次点击。 */
  onClick?: () => unknown;
  children: JSX.Element;
}) {
  return (
    <BaseButton
      type={props.type}
      disabled={props.disabled}
      // 提交过程中变为不可用时，键盘焦点不会丢失。
      focusableWhenDisabled
      pendingAnnouncement="正在处理"
      onClick={() => props.onClick?.()}
      class={[
        "whitespace-nowrap data-disabled:cursor-not-allowed data-disabled:opacity-50 data-pending:cursor-progress data-pending:opacity-60",
        buttonVariants[props.variant ?? "secondary"],
      ]}
    >
      {props.children}
    </BaseButton>
  );
}
