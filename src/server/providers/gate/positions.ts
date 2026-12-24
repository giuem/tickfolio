import { z } from "zod";
import { Decimal, decimalString } from "../../decimal";
import { CredentialsError } from "../errors";
import { warnPermissions } from "../exchange/client";
import { parseResponse } from "../http";
import type { PositionSnapshot, ProviderPosition } from "../types";
import { type Gate, instrumentOf, isPoints, readAll } from "./client";

const holding = (currency: string, quantity: Decimal): ProviderPosition => ({
  instrument: instrumentOf(currency),
  quantity,
});
/** 平台省略或留空时按零算，只用于文档写明“部分模式下才有”的字段。 */
const optionalAmount = decimalString
  .or(z.literal(""))
  .optional()
  .transform((value) => value || new Decimal(0));

const unifiedMode = z.object({
  mode: z.enum(["classic", "single_currency", "multi_currency", "portfolio"]),
});

/** 有没有开通统一账户。classic 表示现货、合约和期权各自独立。 */
export async function isUnified(gate: Gate) {
  return (await gate.get("/unified/unified_mode", unifiedMode)).mode !== "classic";
}

const spotBalance = z.object({
  currency: z.string(),
  available: decimalString,
  locked: decimalString,
});

async function spotAccount(gate: Gate) {
  const balances = await gate.get("/spot/accounts", z.array(spotBalance));
  return balances.map(({ currency, available, locked }) =>
    holding(currency, available.plus(locked)),
  );
}

const unifiedAccount = z.object({
  use_funding: z.boolean().optional(),
  balances: z.record(
    z.string(),
    z.object({ equity: decimalString, iso_balance: optionalAmount, funding: optionalAmount }),
  ),
});

/**
 * 统一账户，已经包含现货。
 * equity 是净值：减去了借款，加上了全仓合约的未实现盈亏和期权市值，但扣掉了逐仓占用的保证金。
 * 开启“余币宝作为保证金”后还包含余币宝，而余币宝另外查询，所以这里减掉。
 */
async function unifiedBalances(gate: Gate) {
  const account = await gate.get("/unified/accounts", unifiedAccount);
  return Object.entries(account.balances).map(([currency, { equity, iso_balance, funding }]) =>
    holding(currency, equity.plus(iso_balance).minus(account.use_funding ? funding : 0)),
  );
}

interface ContractAccount {
  path: string;
  currency: string;
  /** 现货流水里转出到这个账户、从这个账户转入的编码。 */
  codes: string[];
  /** 相加等于账户权益的字段。total 不含未实现盈亏，期权的 equity 已经包含期权市值。 */
  equity: string[];
  /** 开通统一账户后会并入。官方说明只有 USDT 永续和期权。 */
  mergeable?: boolean;
}

const FUTURES_EQUITY = ["total", "unrealised_pnl"];
const CONTRACTS: ContractAccount[] = [
  {
    path: "/futures/usdt",
    currency: "USDT",
    codes: ["701", "702"],
    equity: FUTURES_EQUITY,
    mergeable: true,
  },
  { path: "/futures/btc", currency: "BTC", codes: ["701", "702"], equity: FUTURES_EQUITY },
  { path: "/futures/usd1", currency: "USD1", codes: ["701", "702"], equity: FUTURES_EQUITY },
  { path: "/delivery/usdt", currency: "USDT", codes: ["703", "704"], equity: FUTURES_EQUITY },
  {
    path: "/options",
    currency: "USDT",
    codes: ["1603", "1604"],
    equity: ["equity"],
    mergeable: true,
  },
];

const contractAccount = z.looseObject({
  currency: z.string(),
  margin_mode: z.string().optional(),
});

/** 已经开通的合约账户。merged 表示资金在统一账户里，margin_mode 为 0 时仍然独立。 */
export async function contractAccounts(gate: Gate, unified: boolean) {
  const accounts = CONTRACTS.map(async (contract) => {
    const body = await gate.getContractAccount(`${contract.path}/accounts`, contractAccount);
    if (!body) return [];
    const merged = unified && contract.mergeable === true && body.margin_mode !== "0";
    return [{ ...contract, body, merged }];
  });
  return (await Promise.all(accounts)).flat();
}

const position = z.object({
  pos_margin_mode: z.enum(["isolated", "cross"]),
  unrealised_pnl: decimalString,
});

/** 只计账户权益，不计名义价值。 */
async function contractEquity(gate: Gate, unified: boolean) {
  const accounts = (await contractAccounts(gate, unified)).map(async (account) => {
    const { path, currency, equity, body, merged } = account;
    if (!merged) {
      const fields = z.object(Object.fromEntries(equity.map((field) => [field, decimalString])));
      const parts = parseResponse(fields, body, `Gate 接口 ${path}/accounts `);
      return [holding(currency, Decimal.sum(...Object.values(parts)))];
    }
    if (path !== "/futures/usdt") return [];
    // 逐仓保证金已经算在统一账户里，只差逐仓的未实现盈亏。
    const held = await gate.get(`${path}/positions`, z.array(position), { holding: "true" });
    return held
      .filter(({ pos_margin_mode }) => pos_margin_mode === "isolated")
      .map(({ unrealised_pnl }) => holding(currency, unrealised_pnl));
  });
  return (await Promise.all(accounts)).flat();
}

const marginSide = z.object({
  currency: z.string(),
  available: decimalString,
  locked: decimalString,
  borrowed: decimalString,
  interest: decimalString,
});
const marginAccount = z.object({ base: marginSide, quote: marginSide });

/** 逐仓杠杆，和统一账户无关。available 包含借来的币，所以减去借款和利息。 */
async function isolatedMargin(gate: Gate) {
  const accounts = await gate.get("/margin/user/account", z.array(marginAccount));
  return accounts.flatMap(({ base, quote }) =>
    [base, quote].map(({ currency, available, locked, borrowed, interest }) =>
      holding(currency, available.plus(locked).minus(borrowed).minus(interest)),
    ),
  );
}

const lend = z.object({ currency: z.string(), amount: decimalString, create_time: z.string() });

/** 余币宝活期。amount 是总数，包含已经申请赎回但还没到账的部分。 */
async function simpleEarn(gate: Gate) {
  const lends = await gate.list(
    "/earn/uni/lends",
    lend,
    ({ currency, create_time }) => `${currency}:${create_time}`,
  );
  return lends.map(({ currency, amount }) => holding(currency, amount));
}

const fixedTermPage = z.object({
  data: z.object({
    list: z.array(z.object({ asset: z.string(), principal: decimalString })),
    total: z.string().transform(Number),
  }),
});

/** 余币宝定期，只算本金，利息到账后才计入余额。order_type 1 是当前订单。 */
async function fixedTerm(gate: Gate) {
  const orders = await readAll(async (page) => {
    const query = { order_type: 1, page, limit: 100 };
    return (await gate.get("/earn/fixed-term/user/lend", fixedTermPage, query)).data;
  });
  return orders.map(({ asset, principal }) => holding(asset, principal));
}

const dualOrder = z.object({
  id: z.string(),
  invest_amount: decimalString,
  invest_currency: z.string(),
  status: z.string(),
});
const DUAL_FINISHED = new Set(["SETTLEMENT_SUCCESS", "CANCELED", "FAILED"]);

/** 双币投资，只算本金。按订单经历的先后查询，查询途中开始结算的订单也不会漏掉。 */
async function dualInvestment(gate: Gate, path: string) {
  const orders = new Map<string, ProviderPosition>();
  for (const status of ["HOLD", "SETTLEMENT_PROCESSING"]) {
    for (const order of await gate.list(path, dualOrder, ({ id }) => id, { status })) {
      if (DUAL_FINISHED.has(order.status)) continue;
      orders.set(order.id, holding(order.invest_currency, order.invest_amount));
    }
  }
  return [...orders.values()];
}

const stakingAsset = z.object({
  pid: z.string(),
  mortgage_coin: z.string(),
  mortgage_amount: decimalString,
  type: z.enum(["0", "1", "2"]),
});
const LOCKED = "1";

const redemptionPage = z.object({
  totalCount: z.string().transform(Number),
  list: z.array(
    z.object({ pid: z.string(), coin: z.string(), amount: decimalString, status: z.string() }),
  ),
});
const REDEEMING = "3";

/**
 * 链上赚币。只有锁仓类单独计入：凭证类和美债类会发 GTETH、GTSOL、GUSD 等代币，已经在现货余额里。
 * 赎回途中，锁仓类仍在持仓里，另外两类的代币已经扣掉、原币还没到账，要从订单里补上。
 */
async function staking(gate: Gate) {
  const assets = await gate.get("/earn/staking/assets", z.array(stakingAsset));
  const redemptions = await readAll(async (page) => {
    const query = { type: 1, page };
    const body = await gate.get("/earn/staking/order_list", redemptionPage, query);
    return { list: body.list, total: body.totalCount };
  });
  const locked = assets.filter(({ type }) => type === LOCKED);
  const lockedIds = new Set(locked.map(({ pid }) => pid));
  return [
    ...locked.map(({ mortgage_coin, mortgage_amount }) => holding(mortgage_coin, mortgage_amount)),
    ...redemptions
      .filter(({ pid, status }) => status === REDEEMING && !lockedIds.has(pid))
      .map(({ coin, amount }) => holding(coin, amount)),
  ];
}

const loan = z.object({
  order_id: z.string(),
  status: z.enum([
    "initial",
    "collateral_deducted",
    "collateral_returning",
    "lent",
    "repaying",
    "liquidating",
    "finished",
    "closed_liquidated",
  ]),
  borrow_currencies: z.array(
    z.object({
      currency: z.string(),
      left_repay_principal: decimalString,
      left_repay_interest: decimalString,
    }),
  ),
  collateral_currencies: z.array(
    z.object({ currency: z.string(), left_collateral: decimalString }),
  ),
});
/** 借来的币已经到账、还没有还清的状态。 */
const OWED = new Set(["lent", "repaying", "liquidating"]);
/** 质押物不在余额里的状态。放款前后和放款失败时，质押物也已经划走。 */
const PLEDGED = new Set([...OWED, "collateral_deducted", "collateral_returning"]);

/** 多币种质押借币，活期和定期分开查。借来的币在现货余额里，所以减去负债、加上质押物。 */
async function collateralLoans(gate: Gate) {
  const types = ["current", "fixed"].map((order_type) =>
    gate.list("/loan/multi_collateral/orders", loan, ({ order_id }) => order_id, { order_type }),
  );
  return (await Promise.all(types))
    .flat()
    .flatMap(({ status, borrow_currencies, collateral_currencies }) => [
      ...(OWED.has(status) ? borrow_currencies : []).map((debt) =>
        holding(debt.currency, debt.left_repay_principal.plus(debt.left_repay_interest).neg()),
      ),
      ...(PLEDGED.has(status) ? collateral_currencies : []).map((pledge) =>
        holding(pledge.currency, pledge.left_collateral),
      ),
    ]);
}

/** amount 是余额之和，未实现盈亏和借款另外列出。 */
const netValue = z
  .object({ amount: decimalString, unrealised_pnl: optionalAmount, borrowed: optionalAmount })
  .transform(({ amount, unrealised_pnl, borrowed }) => amount.plus(unrealised_pnl).minus(borrowed));
const totalBalance = z.object({ total: netValue, details: z.record(z.string(), netValue) });

/**
 * 用平台折算成 USDT 的估值的账户。大多没有余额接口。
 * 跨所有余额接口，但分所模式下要逐个交易所查询，所以也用估值。
 */
const ESTIMATED: Record<string, string> = {
  crossex: "跨所",
  quant: "交易机器人",
  meme_box: "Alpha",
  warrant: "权证",
  cbbc: "牛熊证",
};

async function valuation(gate: Gate) {
  const { total, details } = await gate.get("/wallet/total_balance", totalBalance, {
    currency: "USDT",
  });
  const estimated = Object.entries(ESTIMATED).flatMap(([key, name]) => {
    const amount = details[key];
    return amount ? [{ ...holding("USDT", amount), group: { key, name } }] : [];
  });
  return { estimated, reportedTotal: { amount: total, currency: "USDT" } };
}

const keyInfo = z.object({
  key: z.string(),
  user_id: z.string().optional(),
  perms: z.array(z.object({ name: z.string(), read_only: z.boolean() })),
});

function permissionLabel(name: string) {
  if (name.includes("withdraw")) return "提币";
  if (name === "wallet") return "划转";
  return name === "account" ? "账户设置" : "交易";
}

async function readKey(gate: Gate, apiKey: string) {
  try {
    // 官方 SDK 里是一个对象，文档示例里是数组。
    const schema = z.array(keyInfo).or(keyInfo.transform((key) => [key]));
    const keys = await gate.get("/account/main_keys", schema);
    // key 只显示开头，后面是星号。
    const current = keys.find(({ key }) => apiKey.startsWith(key.replace(/\*+$/, "")));
    const writable = current?.perms.filter(({ read_only }) => !read_only) ?? [];
    const labels = new Set(writable.map(({ name }) => permissionLabel(name)));
    return {
      accountIds: current?.user_id ? [current.user_id] : [],
      warnings: warnPermissions([...labels]),
    };
  } catch (error) {
    // 没有勾选“账户信息”权限时查不了，不影响持仓。凭证真的失效时，其他请求也会报错。
    if (error instanceof CredentialsError) return { accountIds: [], warnings: [] };
    throw error;
  }
}

export async function loadSnapshot(gate: Gate, apiKey: string): Promise<PositionSnapshot> {
  const unified = await isUnified(gate);
  const [key, { estimated, reportedTotal }, ...positions] = await Promise.all([
    readKey(gate, apiKey),
    valuation(gate),
    unified ? unifiedBalances(gate) : spotAccount(gate),
    contractEquity(gate, unified),
    isolatedMargin(gate),
    simpleEarn(gate),
    fixedTerm(gate),
    dualInvestment(gate, "/earn/dual/orders"),
    dualInvestment(gate, "/earn/dual/stock/orders"),
    staking(gate),
    collateralLoans(gate),
  ]);
  return {
    // Gate 会列出很多余额为零的币，不必为它们建立资产。
    positions: [...estimated, ...positions.flat()].filter(
      (item) => "quantity" in item && !item.quantity.isZero() && !isPoints(item.instrument.symbol),
    ),
    reportedTotal,
    ...key,
  };
}
