import { currencyRef } from "../exchange/currency";
import type { PositionProvider, ProviderCashFlow, ProviderPosition } from "../types";
import { accountOf, credentials, type Credentials, DAY } from "./api";
import { classicBalances, classicMovements } from "./classic";
import { type Balance, loadPrices, type PriceOf, symbolOf } from "./shared";
import { unifiedBalances, unifiedMovements } from "./unified";

function toPosition({ coin, quantity }: Balance, priceOf: PriceOf): ProviderPosition {
  const instrument = currencyRef(symbolOf(coin));
  const { kind, symbol } = instrument;
  const price = kind === "crypto" && symbol !== "USDT" ? priceOf(symbol) : undefined;
  return { instrument, quantity, ...(price && { price }) };
}

export const bitget: PositionProvider<Credentials> = {
  id: "bitget",
  name: "Bitget",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      { name: "apiKey", label: "API key" },
      { name: "secretKey", label: "Secret key", secret: true },
      { name: "passphrase", label: "Passphrase", secret: true },
    ],
  },
  help: [
    "新建 API key 时选择只读。统一账户勾选“管理”，经典账户勾选现货、合约、杠杆、划转、借贷和税务，其中税务用来识别 P2P 买卖。",
    "子账户要用它自己的 key 单独添加。",
    "统一账户的跟单、交易机器人、双币投资、P2P 账户、CFD 和股票不包括在内。",
  ].join(""),
  schedule: { every: 60, minInterval: 1 },

  async fetchPositions(ctx) {
    const account = await accountOf(ctx);
    const priceOf = await loadPrices(ctx);
    const { balances, reportedTotal, warnings } = account.unified
      ? await unifiedBalances(account, ctx.now, priceOf)
      : await classicBalances(account);
    return {
      accountIds: [account.key.userId],
      positions: balances
        .filter(({ quantity }) => !quantity.isZero())
        .map((balance) => toPosition(balance, priceOf)),
      reportedTotal,
      warnings,
    };
  },

  async fetchCashFlows(ctx, { from, to }) {
    const account = await accountOf(ctx);
    // 接口按创建时间查询，而充值确认以后才到账，所以多查一天，再按到账时间过滤。
    const range = { from: from.getTime() - DAY, to: to.getTime() };
    const movements = account.unified
      ? await unifiedMovements(account, range)
      : await classicMovements(account, range);
    return movements
      .flat()
      .map(({ id, coin, amount, at }): ProviderCashFlow => ({
        externalId: id,
        occurredAt: new Date(at),
        instrument: currencyRef(symbolOf(coin)),
        amount,
      }))
      .filter(
        ({ occurredAt, amount }) => occurredAt > from && occurredAt <= to && !amount.isZero(),
      );
  },
};
