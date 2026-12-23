import { binance } from "./binance";
import { bitget } from "./bitget";
import { evm } from "./evm";
import { gate } from "./gate";
import { ibkr } from "./ibkr";
import { longbridge } from "./longbridge";
import { manual } from "./manual";
import { okx } from "./okx";
import type { PositionProvider } from "./types";

/** 接入新平台只需要写一个文件，再加到这里。页面按这里的顺序列出。 */
const providers = [
  binance,
  bitget,
  gate,
  ibkr,
  longbridge,
  okx,
  evm,
  manual,
] as readonly PositionProvider[];

export function listProviders() {
  return providers;
}

export function getProvider(id: string) {
  const provider = providers.find((candidate) => candidate.id === id);
  if (!provider) throw new Error(`没有这个平台：${id}`);
  return provider;
}
