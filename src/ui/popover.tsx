import { PopoverContent, Popover as PopoverRoot, PopoverTrigger } from "@ui-sdk/solid/popover";
import type { JSX } from "@solidjs/web";

/** 点按钮打开的面板，可以在里面连续操作。点外面或按 Esc 关闭。 */
export function Popover(props: {
  /** 给屏幕阅读器用的面板名称。 */
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 和按钮的哪一边对齐，默认 start。 */
  align?: "start" | "end";
  /** 按钮里的内容。 */
  trigger: JSX.Element;
  triggerClass: string;
  children: JSX.Element;
}) {
  return (
    <PopoverRoot open={props.open} onOpenChange={(open) => props.onOpenChange(open)}>
      <PopoverTrigger class={props.triggerClass}>{props.trigger}</PopoverTrigger>
      <PopoverContent
        aria-label={props.label}
        align={props.align ?? "start"}
        sideOffset={4}
        class="flex max-h-[min(var(--available-height),28rem)] w-72 max-w-(--available-width) flex-col rounded-control border border-line-strong bg-raised font-normal text-text outline-none"
      >
        {props.children}
      </PopoverContent>
    </PopoverRoot>
  );
}
