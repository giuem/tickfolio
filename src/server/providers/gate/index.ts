import type { PositionProvider } from "../types";
import { connect, credentials, type Credentials } from "./client";
import { bookWarnings, loadCashFlows } from "./flows";
import { loadSnapshot } from "./positions";

const help = `新建 APIv4 Key 时，勾选下面的权限，全部选“只读”：现货/杠杆、永续合约、交割合约、期权、理财、借贷、统一账户、钱包、账户信息。

- 子账户要用它自己的 key 单独添加。
- 跨所、交易机器人和 Alpha 只有折算成 USDT 的总额，没有明细。
- 跟单、TradFi、股票、支付账户，以及 Launchpool 和基金类产品不计入资产，转入和转出记为出入金。`;

export const gate: PositionProvider<Credentials> = {
  id: "gate",
  name: "Gate",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      { name: "apiKey", label: "API key" },
      { name: "secretKey", label: "Secret key", secret: true },
    ],
  },
  help,
  schedule: { every: 60, minInterval: 1 },

  async fetchPositions(ctx) {
    const client = connect(ctx);
    const [snapshot, warnings] = await Promise.all([
      loadSnapshot(client, ctx.credentials.apiKey),
      bookWarnings(client, ctx.now),
    ]);
    return { ...snapshot, warnings: [...(snapshot.warnings ?? []), ...warnings] };
  },

  fetchCashFlows(ctx, range) {
    return loadCashFlows(connect(ctx), range);
  },
};
