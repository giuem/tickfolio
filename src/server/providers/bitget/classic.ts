import { z } from "zod";
import { Decimal, decimalString } from "../../decimal";
import { warnPermissions } from "../exchange/client";
import { type Bitget, type Classic, ifOpened, type Range, time } from "./api";
import {
  type Balance,
  isTransfer,
  labelsOf,
  loans,
  type Movement,
  transfer,
  transfers,
  wallet,
  withElite,
} from "./shared";

/** 没有冻结时，有的接口返回空字符串。 */
const optionalAmount = z.preprocess((value) => value || "0", decimalString);

const spotBalance = z.object({
  coin: z.string(),
  available: decimalString,
  frozen: optionalAmount,
  locked: optionalAmount,
  limitAvailable: optionalAmount,
});
type SpotBalance = z.infer<typeof spotBalance>;

const sumBalance = ({ coin, available, frozen, locked, limitAvailable }: SpotBalance): Balance => ({
  coin,
  quantity: Decimal.sum(available, frozen, locked, limitAvailable),
});

async function classicSpot({ get }: Bitget) {
  const balances = await get("/api/v2/spot/account/assets", z.array(spotBalance));
  return balances.map(sumBalance);
}

async function classicFunding({ get }: Bitget) {
  const request = get("/api/v2/account/funding-assets", z.array(spotBalance));
  return (await ifOpened(request, [])).map(sumBalance);
}

const futuresAccount = z.object({
  marginCoin: z.string(),
  accountEquity: decimalString,
  assetMode: z.string().optional(),
  assetList: z.array(z.object({ coin: z.string(), balance: decimalString })).nullish(),
});

/**
 * accountEquity 是保证金币种的权益，包含未实现盈亏。
 * 联合保证金模式下，它不包含用作保证金的其他币种，要从 assetList 加上。
 */
async function classicFutures({ get }: Bitget, productType: string) {
  const path = "/api/v2/mix/account/accounts";
  const list = await ifOpened(get(path, z.array(futuresAccount), { productType }), []);
  return list.flatMap(({ marginCoin, accountEquity, assetMode, assetList }): Balance[] => {
    const others = assetMode === "union" ? (assetList ?? []) : [];
    return [
      { coin: marginCoin, quantity: accountEquity },
      ...others
        .filter(({ coin }) => coin !== marginCoin)
        .map(({ coin, balance }) => ({ coin, quantity: balance })),
    ];
  });
}

const marginBalance = z.object({ coin: z.string(), net: decimalString });

/** net 已经减去借款和利息。 */
async function classicMargin({ get }: Bitget, mode: "crossed" | "isolated") {
  const request = get(`/api/v2/margin/${mode}/account/assets`, z.array(marginBalance));
  return (await ifOpened(request, [])).map(({ coin, net }) => ({ coin, quantity: net }));
}

const futuresBot = z.object({ coin: z.string(), equity: decimalString });
const spotBot = spotBalance.pick({ coin: true, available: true, frozen: true });

/** 只有合约机器人返回 equity。 */
async function classicBots({ get }: Bitget) {
  const path = "/api/v2/account/bot-assets";
  const [futures, spot] = await Promise.all([
    ifOpened(get(path, z.array(futuresBot), { accountType: "futures" }), []),
    ifOpened(get(path, z.array(spotBot), { accountType: "spot" }), []),
  ]);
  return [
    ...futures.map(({ coin, equity }) => ({ coin, quantity: equity })),
    ...spot.map(({ coin, available, frozen }) => ({ coin, quantity: available.plus(frozen) })),
  ];
}

const earnBalance = z.object({ coin: z.string(), amount: decimalString });

async function classicEarn({ get }: Bitget) {
  const request = get("/api/v2/earn/account/assets", z.array(earnBalance));
  return (await ifOpened(request, [])).map(({ coin, amount }) => ({ coin, quantity: amount }));
}

const CLASSIC_PERMISSIONS: Record<string, string> = {
  coow: "交易",
  cpow: "交易",
  stow: "交易",
  smow: "交易",
  ttow: "交易",
  p2p: "交易",
  pllw: "借贷",
  wtow: "划转",
  wwow: "提币",
};
const canReadP2p = (authorities: string[]) =>
  authorities.includes("taxr") || authorities.includes("taxw");

const accountTotals = z.array(z.object({ accountType: z.string(), usdtBalance: decimalString }));

export async function classicBalances({ api, key }: Classic) {
  const [totals, debtBalances, ...groups] = await Promise.all([
    ifOpened(api.get("/api/v2/account/all-account-balance", accountTotals), undefined),
    loans(api, "/api/v2/earn/loan/debts"),
    classicSpot(api),
    classicFunding(api),
    classicFutures(api, "USDT-FUTURES"),
    classicFutures(api, "COIN-FUTURES"),
    classicFutures(api, "USDC-FUTURES"),
    classicMargin(api, "crossed"),
    classicMargin(api, "isolated"),
    classicBots(api),
    classicEarn(api),
  ]);
  const balances = [...groups.flat(), ...debtBalances];
  // 平台的各账户估值里没有质押借贷这一类。
  const reportedTotal = totals && {
    amount: Decimal.sum(
      0,
      ...totals.map(({ usdtBalance }) => usdtBalance),
      ...debtBalances.map(({ usdt }) => usdt),
    ),
    currency: "USDT",
  };
  const warnings = warnPermissions(labelsOf(key.authorities, CLASSIC_PERMISSIONS));
  if (!canReadP2p(key.authorities)) {
    warnings.push("这个 API key 没有“税务”的只读权限，P2P 买卖会被算成收益或亏损。");
  }
  return {
    balances: await withElite(api, "/api/v2/earn/elite/assets", balances),
    reportedTotal,
    warnings,
  };
}

const classicTransfers = z
  .array(transfer)
  .transform((rows) => ({ rows, next: rows.at(-1)?.transferId }));

const classicBills = z
  .array(
    z.object({
      billId: z.string(),
      coin: z.string(),
      businessType: z.string(),
      size: decimalString,
      cTime: time,
    }),
  )
  .transform((rows) => ({ rows, next: rows.at(-1)?.billId }));

/** 现货账单里的法币和 C2C。账单金额带正负号。和 P2P 账户之间的划转不算，P2P 账户也在持仓里。 */
async function classicFiat({ records }: Bitget, range: Range) {
  const read = (groupType: string) =>
    records("/api/v2/spot/account/bills", classicBills, ({ billId }) => billId, range, {
      groupType,
    });
  const rows = (await Promise.all([read("fait"), read("c2c")])).flat();
  return rows
    .filter(({ businessType }) => !isTransfer(businessType))
    .map(({ billId, coin, size, cTime }) => ({
      id: `bill:${billId}`,
      coin,
      amount: size,
      at: cTime,
    }));
}

const p2pRecords = z
  .array(
    z.object({
      id: z.string(),
      coin: z.string(),
      p2pTaxType: z.string(),
      balance: decimalString,
      ts: time,
    }),
  )
  .transform((rows) => ({ rows, next: rows.at(-1)?.id }));

/** P2P 账户没有账单接口，只有税务记录列出了买卖。 */
async function classicP2p({ records }: Bitget, range: Range) {
  const path = "/api/v2/tax/p2p-record";
  const rows = await ifOpened(
    records(path, p2pRecords, ({ id }) => id, range, {}, 1_100),
    [],
  );
  return rows.flatMap(({ id, coin, p2pTaxType, balance, ts }): Movement[] => {
    const type = p2pTaxType.toLowerCase();
    if (type !== "buy" && type !== "sell") return [];
    const amount = type === "buy" ? balance.abs() : balance.abs().neg();
    return [{ id: `p2p:${id}`, coin, amount, at: ts }];
  });
}

export async function classicMovements({ api, key }: Classic, range: Range) {
  const path = "/api/v2/spot/account/sub-main-trans-record";
  const isOwn = (userId: string) => userId === key.userId;
  return Promise.all([
    wallet(api, "/api/v2/spot/wallet", range),
    transfers(api, path, classicTransfers, range, isOwn),
    classicFiat(api, range),
    canReadP2p(key.authorities) ? classicP2p(api, range) : [],
  ]);
}
