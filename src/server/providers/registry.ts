import { ibkr } from "./ibkr";
import { longbridge } from "./longbridge";
import { okx } from "./okx";
import type { PositionProvider } from "./types";

/** 接入新平台只需要写一个文件，再加到这里。 */
const providers = [ibkr, longbridge, okx] as readonly PositionProvider[];

export function listProviders() {
  return providers;
}

export function getProvider(id: string) {
  const provider = providers.find((candidate) => candidate.id === id);
  if (!provider) throw new Error(`没有这个平台：${id}`);
  return provider;
}
