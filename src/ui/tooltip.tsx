import { TooltipContent, Tooltip as TooltipRoot, TooltipTrigger } from "@ui-sdk/solid/tooltip";
import type { JSX } from "@solidjs/web";

/** 鼠标停上去显示补充的文字。手机上没有悬停，点一下也能打开。 */
export function Tooltip(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 显示的文字，可以选中。 */
  text: string | undefined;
  children: JSX.Element;
}) {
  return (
    <TooltipRoot
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
      delay={100}
      closeDelay={150}
      toggleable
    >
      <TooltipTrigger class="rounded-sm hover:text-text">{props.children}</TooltipTrigger>
      <TooltipContent
        sideOffset={4}
        class="max-w-[calc(100vw-2rem)] rounded-control border border-line-strong bg-raised px-2.5 py-1.5 text-caption break-all text-text select-text"
      >
        {props.text}
      </TooltipContent>
    </TooltipRoot>
  );
}
