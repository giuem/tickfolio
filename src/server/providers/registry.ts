import type { PositionProvider } from "./types";

/** 接入新平台只需要写一个文件，再加到这里。 */
const providers: PositionProvider<never>[] = [];

export function listProviders() {
  return providers as unknown as readonly PositionProvider[];
}

export function getProvider(id: string) {
  const provider = listProviders().find((candidate) => candidate.id === id);
  if (!provider) throw new Error(`没有这个平台：${id}`);
  return provider;
}
