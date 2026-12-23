import type { PositionProvider } from "./types";

/** 持仓由用户自己填写，没有可以更新的来源。 */
export const manual: PositionProvider<undefined> = {
  id: "manual",
  name: "手动录入",
  auth: { type: "none" },
  help: "适合 A 股、场外基金和没有接口的资产。",
  schedule: { every: 1440, minInterval: 0 },
  fetchPositions() {
    throw new Error("手动录入的账户不需要更新");
  },
};
