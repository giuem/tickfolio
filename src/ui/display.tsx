import type { JSX } from "@solidjs/web";
import { type Accessor, createContext, useContext } from "solid-js";
import type { DisplaySettings } from "./display-cookie";
import type { Currency } from "./format";

export interface Display {
  currency: Accessor<Currency>;
  hidden: Accessor<boolean>;
}

export const DisplayContext = createContext<Display>();

export const useDisplay = () => useContext(DisplayContext);

/**
 * 页面里的金额按数据自己的货币显示。切换货币后、新数据到达前，旧金额不会配上新的货币符号。
 * 隐藏时拿到的不是真实金额，所以要等新数据到了才显示。
 */
export function DisplayScope(props: { settings: DisplaySettings; children: JSX.Element }) {
  const outer = useDisplay();
  const display: Display = {
    currency: () => props.settings.currency,
    hidden: () => outer.hidden() || props.settings.hidden,
  };
  return <DisplayContext value={display}>{props.children}</DisplayContext>;
}
