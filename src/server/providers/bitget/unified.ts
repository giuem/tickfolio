import { z } from "zod";
import { Decimal, decimalString } from "../../decimal";
import { TemporaryError } from "../errors";
import { warnPermissions } from "../exchange/client";
import { type Bitget, DAY, ifOpened, type Range, time, type Unified } from "./api";
import {
  type Balance,
  isTransfer,
  labelsOf,
  loans,
  type PriceOf,
  symbolOf,
  transfer,
  transfers,
  wallet,
  withElite,
} from "./shared";

const UNIFIED_PERMISSIONS: Record<string, string> = {
  uta_trade: "交易",
  copy_futures_order: "交易",
  uta_mgt: "划转",
  withdraw: "提币",
};
const settings = z.object({ accountMode: z.string() });
const unifiedAssets = z.object({
  accountEquity: decimalString,
  assets: z.array(z.object({ coin: z.string(), equity: decimalString })),
});
const fundingAssets = z.array(z.object({ coin: z.string(), balance: decimalString }));

/** 切换期间资产正在两种账户之间转移，两边都查不全。 */
async function assertSettled({ get }: Bitget) {
  const { accountMode } = await get("/api/v3/account/settings", settings);
  if (accountMode === "upgrading" || accountMode === "switching") {
    throw new TemporaryError("Bitget 正在切换账户模式，完成后会自动恢复更新。");
  }
}

const holdings = z
  .object({
    resultList: z.array(
      z.object({
        productId: z.string(),
        orderId: z.string().nullish(),
        productCoin: z.string(),
        holdAmount: decimalString,
      }),
    ),
    endId: z.string().nullish(),
  })
  .transform(({ resultList, endId }) => ({ rows: resultList, next: endId ?? undefined }));
const savingsTotal = z.object({ usdtAmount: decimalString });

/** 简单赚币只能按申购时间查，每次最多三个月，所以从注册那天开始分段查。 */
async function savings({ api, key }: Unified, now: Date) {
  const { usdtAmount } = await ifOpened(api.get("/api/v3/earn/savings/account", savingsTotal), {
    usdtAmount: new Decimal(0),
  });
  if (usdtAmount.isZero()) return { usdtAmount, balances: [] };
  const read = async (periodType: "flexible" | "fixed") => {
    type Row = z.infer<typeof holdings>["rows"][number];
    const idOf = ({ productId, orderId }: Row) =>
      periodType === "fixed" ? `${productId}:${orderId}` : productId;
    const rows = await api.records(
      "/api/v3/earn/savings/assets",
      holdings,
      idOf,
      { from: key.regisTime, to: now.getTime(), span: 89 * DAY },
      { periodType },
    );
    // 同一产品的活期只有一笔持仓，可能在几段时间里重复出现。
    return [...new Map(rows.map((row) => [idOf(row), row])).values()];
  };
  const rows = (await Promise.all([read("flexible"), read("fixed")])).flat();
  return {
    usdtAmount,
    balances: rows.map(({ productCoin, holdAmount }) => ({
      coin: productCoin,
      quantity: holdAmount,
    })),
  };
}

const sharkFinTotal = z.object({ usdtSubscribeAmount: decimalString });
const cashPlusTotal = z.object({ balance: decimalString });

export async function unifiedBalances(account: Unified, now: Date, priceOf: PriceOf) {
  const { api, key } = account;
  const none = new Decimal(0);
  const [trading, funding, saved, sharkFin, cashPlus, debtBalances] = await Promise.all([
    // 权益已经包含逐仓保证金、未实现盈亏和负债，所以不再查持仓和借款。
    api.get("/api/v3/account/assets", unifiedAssets),
    api.get("/api/v3/account/funding-assets", fundingAssets),
    savings(account, now),
    // 鲨鱼鳍的明细接口没有金额，只能用折算成 USDT 的总额。
    ifOpened(api.get("/api/v3/earn/sharkfin/account", sharkFinTotal), {
      usdtSubscribeAmount: none,
    }),
    // Cash+ 的份额以美元计。
    ifOpened(api.get("/api/v3/earn/cashplus/positions", cashPlusTotal), { balance: none }),
    loans(api, "/api/v3/loan/debts"),
    assertSettled(api),
  ]);
  const valued: Balance[] = [
    ...trading.assets.map(({ coin, equity }) => ({ coin, quantity: equity })),
    ...saved.balances,
  ];
  const balances = await withElite(api, "/api/v3/earn/elite-assets", [
    ...valued,
    ...funding.map(({ coin, balance }) => ({ coin, quantity: balance })),
    { coin: "USDT", quantity: sharkFin.usdtSubscribeAmount },
    { coin: "USD", quantity: cashPlus.balance },
    ...debtBalances,
  ]);
  // 平台只给出统一账户和简单赚币的估值，其余部分用行情估值。有估不出的资产时不核对。
  const others = balances
    .slice(valued.length)
    .filter(({ quantity }) => !quantity.isZero())
    .map(({ coin, quantity }) => priceOf(symbolOf(coin))?.times(quantity));
  const reportedTotal = others.every((value) => value !== undefined)
    ? {
        amount: Decimal.sum(trading.accountEquity, saved.usdtAmount, ...others),
        currency: "USD",
      }
    : undefined;
  // permissions 不分读写，只读的 key 也会列出来。permType 的写法不统一，文档里有 read-and-write、read_write 和 Read/Write。
  const writable = /write/i.test(key.permType) ? key.permissions : [];
  return {
    balances,
    reportedTotal,
    warnings: warnPermissions(labelsOf(writable, UNIFIED_PERMISSIONS)),
  };
}

const unifiedTransfers = z
  .object({ list: z.array(transfer), cursor: z.string().nullish() })
  .transform(({ list, cursor }) => ({ rows: list, next: cursor ?? undefined }));

const fundingBills = z
  .object({
    list: z.array(
      z.object({
        id: z.string(),
        coin: z.string(),
        groupType: z.string(),
        type: z.string(),
        amount: decimalString,
        ts: time,
      }),
    ),
    cursor: z.string().nullish(),
  })
  .transform(({ list, cursor }) => ({ rows: list, next: cursor ?? undefined }));

/** 统一账户的这些产品查不到余额，不在持仓里，所以转进转出要算出入金，否则会变成亏损和盈利。 */
const UNTRACKED = new Set(
  [
    "strategy_open robot_close robot_account_transfer_in robot_account_transfer_out",
    "trend_subscribe trend_settle range_subscribe range_settle snowball_subscribe snowball_settle",
    "wealth_subscribe wealth_redeem spot_dca_subscribe spot_dca_redeem",
    "bgb_stake bgb_redeem on_chain_earn_stake on_chain_earn_redeem",
    "cfd_transfer_out cfd_transfer_out_fail_refund cfd_transfer_in",
    "stock_deposit stock_deposit_fail_return stock_withdraw",
    // 付款和跨站点划转，钱离开了 Bitget。
    "pay pay_refund cross_site_transfer_in cross_site_transfer_out",
  ].flatMap((types) => types.split(" ")),
);

/** 资金账户账单。只能查最近 90 天。 */
async function unifiedFunding({ records }: Bitget, { from, to }: Range) {
  const path = "/api/v3/account/funding-financial-records";
  const range = { from: Math.max(from, to - 89 * DAY), to };
  const rows = await records(path, fundingBills, ({ id }) => id, range);
  return rows
    .filter(({ groupType, type }) =>
      groupType === "fait" ? !isTransfer(type) : UNTRACKED.has(type),
    )
    .map(({ id, coin, amount, ts }) => ({ id: `bill:${id}`, coin, amount, at: ts }));
}

/** 统一账户查不到 P2P 账户的余额，所以 P2P 买到的币在转出 P2P 账户时才算流入。 */
const TRACKED = new Set(["spot", "uta", "unified"]);

export async function unifiedMovements({ api, key }: Unified, range: Range) {
  const path = "/api/v3/account/sub-transfer-record";
  const isOwn = (userId: string, type: string) => userId === key.userId && TRACKED.has(type);
  return Promise.all([
    wallet(api, "/api/v3/account", range),
    transfers(api, path, unifiedTransfers, range, isOwn),
    unifiedFunding(api, range),
  ]);
}
