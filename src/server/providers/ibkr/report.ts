import { z } from "zod";
import { addDays } from "../../calendar";
import { Decimal, decimalString } from "../../decimal";
import { sessionClose } from "../../prices/sessions";
import { cashInstrument, toCurrency } from "../cash";
import { TemporaryError } from "../errors";
import type {
  PositionSnapshot,
  ProviderCashFlow,
  ProviderIncome,
  ProviderPosition,
} from "../types";
import type { ReportRange } from "./flex";
import { contractFields, dividendPayer, toInstrument } from "./instruments";
import { findChild, type XmlElement } from "./xml";

/** 日期格式可以在 Query 里选，这两种不会有歧义。 */
const flexDate = z
  .string()
  .regex(/^\d{4}-?\d{2}-?\d{2}$/)
  .transform((text) => text.replace(/^(\d{4})-?(\d{2})-?(\d{2})$/, "$1-$2-$3"));
const optionalAmount = z
  .string()
  .optional()
  .transform((text) => text || "0")
  .pipe(decimalString);

interface Section<T> {
  title: string;
  tag: string;
  row: z.ZodType<T>;
  /** 同一节可以同时勾选汇总和明细，两者重复，所以只取这一种。 */
  detail?: { level: string; option: string };
}
const section = <T>(value: Section<T>) => value;

const accountInformation = section({
  title: "Account Information",
  tag: "AccountInformation",
  row: z.object({ currency: z.string().min(1) }),
});
const netAssetValue = section({
  title: "Net Asset Value (NAV) in Base",
  tag: "EquitySummaryInBase",
  row: z.object({
    reportDate: flexDate,
    total: decimalString,
    cash: decimalString,
    stock: decimalString,
    options: decimalString,
    bonds: decimalString,
    notes: decimalString,
    commodities: decimalString,
    interestAccruals: decimalString,
    dividendAccruals: decimalString,
    // 官方手册没有列出下面这些字段，有就用。
    funds: optionalAmount,
    crypto: optionalAmount,
    ipoSubscription: optionalAmount,
    cfdUnrealizedPl: optionalAmount,
    forexCfdUnrealizedPl: optionalAmount,
  }),
});
type NetAssetValue = z.infer<typeof netAssetValue.row>;
const cashReport = section({
  title: "Cash Report",
  tag: "CashReport",
  row: z.object({
    currency: z.string(),
    endingCash: decimalString,
    depositWithdrawals: decimalString,
    // 只用来检查 Cash Transactions 有没有勾选对应的明细。
    dividends: optionalAmount,
    paymentInLieu: optionalAmount,
    withholdingTax: optionalAmount,
    brokerInterest: optionalAmount,
    otherFees: optionalAmount,
  }),
  detail: { level: "Currency", option: "Currency Breakout" },
});
const openPositions = section({
  title: "Open Positions",
  tag: "OpenPositions",
  row: z.object({
    ...contractFields,
    position: decimalString,
    markPrice: decimalString,
    positionValue: decimalString,
    // 没有勾选时不显示成本，不影响其他内容。
    costBasisMoney: optionalAmount,
  }),
  detail: { level: "SUMMARY", option: "Summary" },
});
const cashTransactions = section({
  title: "Cash Transactions",
  tag: "CashTransactions",
  row: z.object({
    type: z.string(),
    currency: z.string(),
    amount: decimalString,
    reportDate: flexDate,
    transactionID: z.string().min(1),
    // 和资产无关的记录没有这些内容，所以不在这里校验。
    assetCategory: z.string().optional(),
    symbol: z.string().optional(),
    description: z.string().optional(),
    listingExchange: z.string().optional(),
    multiplier: z.string().optional(),
  }),
  detail: { level: "DETAIL", option: "Detail" },
});
const transfers = section({
  title: "Transfers",
  tag: "Transfers",
  row: z.object({
    ...contractFields,
    quantity: decimalString,
    cashTransfer: decimalString,
    reportDate: flexDate,
    transactionID: z.string().min(1),
  }),
  detail: { level: "TRANSFER", option: "Transfer" },
});
const sections = [
  accountInformation,
  netAssetValue,
  cashReport,
  openPositions,
  cashTransactions,
  transfers,
];

/** Query 改好后用原来的凭证就能恢复，所以按临时故障处理，不要求重新连接。 */
const misconfigured = (problem: string) =>
  new TemporaryError(`Flex Query 的设置不完整：${problem}。`);

/** 把属性名换成 Query 页面上的字段名，例如 markPrice 换成 Mark Price。 */
function fieldLabel(attribute: string) {
  const renamed: Record<string, string> = { position: "Quantity", assetCategory: "Asset Class" };
  const words = attribute.replace(/([a-z])([A-Z])/g, "$1 $2");
  return renamed[attribute] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

function readFields<T>({ title, row }: Section<T>, { attributes }: XmlElement): T {
  const result = row.safeParse(attributes);
  if (result.success) return result.data;
  const names = new Set(result.error.issues.map((issue) => String(issue.path[0])));
  const absent = [...names].filter((name) => !(name in attributes));
  if (absent.length > 0) {
    throw misconfigured(`${title} 没有勾选字段 ${absent.map(fieldLabel).join("、")}`);
  }
  throw new TemporaryError(
    `IBKR 报表里 ${title} 的 ${[...names].map(fieldLabel).join("、")} 无法识别。`,
  );
}

/** nonEmpty 表示根据净值，这一节不应该是空的。 */
function readRows<T>(statement: XmlElement, section: Section<T>, nonEmpty = false): T[] {
  const { title, tag, detail } = section;
  const all = findChild(statement, tag)!.children;
  const rows = detail
    ? all.filter(({ attributes }) => attributes.levelOfDetail === detail.level)
    : all;
  if (detail && rows.length === 0 && (nonEmpty || all.length > 0)) {
    throw misconfigured(`${title} 没有勾选选项 ${detail.option}，或者没有勾选字段 Level of Detail`);
  }
  return rows.map((row) => readFields(section, row));
}

const sum = (values: Decimal[]) =>
  values.reduce((total, value) => total.plus(value), new Decimal(0));

const isDeposit = (type: string) =>
  type === "Deposits/Withdrawals" || type === "Deposits & Withdrawals";

/** Cash Transactions 里的 type 属于哪一类。出入金另外处理，没有列出的不算。 */
const incomeKinds: Record<string, ProviderIncome["kind"]> = {
  Dividends: "dividend",
  "Payment In Lieu Of Dividends": "dividend",
  "Withholding Tax": "tax",
  "871(m) Withholding": "tax",
  "Broker Interest Paid": "interest",
  "Broker Interest Received": "interest",
  "Bond Interest Paid": "interest",
  "Bond Interest Received": "interest",
  "Other Fees": "fee",
  "Advisor Fees": "fee",
  "Commission Adjustments": "fee",
};

/** Cash Report 的合计对应 Cash Transactions 里的哪个选项，有合计时应该至少有一条这些类型的明细。 */
const incomeOptions = [
  { total: "dividends", types: ["Dividends"], option: "Dividends" },
  {
    total: "paymentInLieu",
    types: ["Payment In Lieu Of Dividends"],
    option: "Payment in Lieu of Dividends",
  },
  {
    total: "withholdingTax",
    types: ["Withholding Tax", "871(m) Withholding"],
    option: "Withholding Tax",
  },
  {
    total: "brokerInterest",
    types: ["Broker Interest Paid", "Broker Interest Received"],
    option: "Broker Interest Paid 和 Received",
  },
  {
    total: "otherFees",
    types: ["Other Fees", "Advisor Fees", "Commission Adjustments"],
    option: "Other Fees",
  },
] as const;

const statementHeader = z.object({
  accountId: z.string().min(1),
  fromDate: flexDate,
  toDate: flexDate.optional(),
});

function readStatement(statement: XmlElement, range: ReportRange | undefined) {
  const header = statementHeader.safeParse(statement.attributes);
  if (!header.success) throw misconfigured("Date Format 要选 yyyyMMdd");
  if (range && header.data.toDate !== range.to) {
    throw new TemporaryError(`IBKR 没有给出截至 ${range.to} 的报表。`);
  }
  if (!range && statement.attributes.period !== "Last365CalendarDays") {
    throw misconfigured("Period 要选 Last 365 Calendar Days");
  }
  const missing = sections.filter(({ tag }) => !findChild(statement, tag));
  if (missing.length > 0) {
    throw misconfigured(`没有勾选 ${missing.map(({ title }) => title).join("、")}`);
  }
  return {
    ...header.data,
    base: readFields(accountInformation, findChild(statement, accountInformation.tag)!).currency,
    history: readRows(statement, netAssetValue),
    statement,
  };
}

function readPositions(statement: XmlElement, nav: NetAssetValue | undefined) {
  const holdings = nav
    ? [nav.stock, nav.options, nav.bonds, nav.notes, nav.funds, nav.commodities, nav.crypto]
    : [];
  const rows = readRows(
    statement,
    openPositions,
    holdings.some((value) => !value.isZero()),
  );
  const settled: string[] = [];
  const positions = rows.flatMap((row): ProviderPosition[] => {
    if (row.position.isZero()) return [];
    const found = toInstrument(row);
    if (!found) {
      settled.push(row.symbol);
      return [];
    }
    const quantity = row.position.times(found.units ?? 1);
    // 债券按面值的百分比报价，单价要用市值折算。
    const isBond = row.assetCategory === "BOND" || row.assetCategory === "BILL";
    const price = isBond ? row.positionValue.div(quantity) : row.markPrice;
    // 总成本除以数量，期权和债券就不用区分单位。文档没有说明空头的正负号，成本单价都当作正数。
    const unitCost = row.costBasisMoney.isZero()
      ? undefined
      : row.costBasisMoney.div(quantity).abs();
    return [{ instrument: found.instrument, quantity, price, unitCost }];
  });
  return { positions, settled };
}

/**
 * 应计利息、股息和未结算款项，并入基础货币的现金。
 * 不计入的话，除息日会出现一次假亏损，派息日再出现一次假盈利。
 */
function readAccruals(nav: NetAssetValue, base: string): ProviderPosition {
  return {
    instrument: cashInstrument(base),
    quantity: sum([
      nav.interestAccruals,
      nav.dividendAccruals,
      nav.ipoSubscription,
      nav.cfdUnrealizedPl,
      nav.forexCfdUnrealizedPl,
    ]),
  };
}

/** 报表日期对应的时刻，取美股收盘。持仓、单价和出入金都用它，才会落在同一天。 */
export const settledAt = (reportDate: string) => sessionClose("US", reportDate);

function readCashFlows(
  statement: XmlElement,
  accountId: string,
  depositsExpected: boolean,
): ProviderCashFlow[] {
  // 账户之间互转时，双方的流水号相同。
  const shared = (row: { reportDate: string; transactionID: string }) => ({
    externalId: `${accountId}:${row.transactionID}`,
    occurredAt: settledAt(row.reportDate),
  });
  const deposits = readRows(statement, cashTransactions).filter(({ type }) => isDeposit(type));
  if (depositsExpected && deposits.length === 0) {
    throw misconfigured("Cash Transactions 没有勾选选项 Deposits & Withdrawals");
  }
  return [
    ...deposits.map((row) => ({
      ...shared(row),
      instrument: cashInstrument(row.currency),
      amount: row.amount,
    })),
    ...readRows(statement, transfers).flatMap((row) => {
      if (row.assetCategory === "CASH") {
        return [
          { ...shared(row), instrument: cashInstrument(row.currency), amount: row.cashTransfer },
        ];
      }
      const found = toInstrument(row);
      if (!found) return [];
      const amount = row.quantity.times(found.units ?? 1);
      return [{ ...shared(row), instrument: found.instrument, amount }];
    }),
  ];
}

function readIncomes(statement: XmlElement, accountId: string): ProviderIncome[] {
  const rows = readRows(statement, cashTransactions).filter(({ type }) => type in incomeKinds);
  return rows.flatMap((row, index) => {
    const kind = incomeKinds[row.type];
    if (!kind) return [];
    // 同一天的借券费和借出收入会共用一个流水号。最后一条用原来的，前面的加上序号。
    const { transactionID } = row;
    const later = rows.slice(index + 1).filter((other) => other.transactionID === transactionID);
    const suffix = later.length > 0 ? `/${later.length}` : "";
    return [
      {
        externalId: `${accountId}:${transactionID}${suffix}`,
        occurredAt: settledAt(row.reportDate),
        kind,
        amount: row.amount,
        currency: toCurrency(row.currency),
        ...((kind === "dividend" || kind === "tax") && { instrument: dividendPayer(row) }),
      },
    ];
  });
}

export interface Report {
  snapshot: PositionSnapshot;
  /** 报表覆盖的全部出入金。 */
  cashFlows: ProviderCashFlow[];
  /** 报表覆盖的分红、利息和费用。Query 没有勾选这些明细时为空。 */
  incomes: ProviderIncome[] | undefined;
  /** 这个时刻之后的出入金都在报表里。 */
  coveredSince: Date;
  /** 有净值的日期，从旧到新。不含开户后还没有入金的日子。 */
  days: string[];
}

/**
 * 一次读完整份报表，这样连接时就能发现缺少的内容，不用等到第一次取出入金。
 * 请求时指定了日期的，要用 range 核对，避免把别的日期当成那天的持仓。
 */
export function readReport(root: XmlElement, range?: ReportRange): Report {
  const statements = (findChild(root, "FlexStatements")?.children ?? []).map((statement) =>
    readStatement(statement, range),
  );
  if (statements.length === 0) throw new TemporaryError("IBKR 返回的报表里没有账户。");
  if (new Set(statements.map(({ accountId }) => accountId)).size < statements.length) {
    throw misconfigured("Breakout by Day 要选 No");
  }
  const navs = statements
    .flatMap(({ history }) => history)
    .toSorted((a, b) => (a.reportDate < b.reportDate ? -1 : 1));
  const reportDate = navs.at(-1)?.reportDate;
  if (!reportDate) throw new TemporaryError("IBKR 返回的报表里没有净值。");
  if (range && reportDate !== range.to) {
    throw new TemporaryError(`IBKR 的报表里没有 ${range.to} 的净值。`);
  }
  const funded = navs.find(({ total }) => !total.isZero())?.reportDate;

  const accounts = statements.map(({ statement, accountId, base, history }) => {
    const nav = history.find((row) => row.reportDate === reportDate);
    const balances = readRows(statement, cashReport, nav && !nav.cash.isZero());
    const holdings = readPositions(statement, nav);
    const positions: ProviderPosition[] = [
      ...balances.map((row) => ({
        instrument: cashInstrument(row.currency),
        quantity: row.endingCash,
      })),
      ...holdings.positions,
    ];
    if (nav) positions.push(readAccruals(nav, base));
    else if (holdings.positions.length > 0 || balances.some((row) => !row.endingCash.isZero())) {
      throw new TemporaryError(`IBKR 的报表里有一个子账户缺少 ${reportDate} 的净值。`);
    }
    const depositsExpected = balances.some((row) => !row.depositWithdrawals.isZero());
    const cashFlows = readCashFlows(statement, accountId, depositsExpected);
    const incomes = readIncomes(statement, accountId);
    const listed = new Set(readRows(statement, cashTransactions).map(({ type }) => type));
    const unchecked = incomeOptions.filter(
      ({ total, types }) =>
        balances.some((row) => !row[total].isZero()) && !types.some((type) => listed.has(type)),
    );
    return {
      base: toCurrency(base),
      total: nav?.total ?? new Decimal(0),
      positions,
      settled: holdings.settled,
      cashFlows,
      incomes,
      unchecked: unchecked.map(({ option }) => option),
    };
  });

  // 子账户的基础货币不同时没有现成的合计，就不提供。
  const [currency, ...others] = new Set(accounts.map(({ base }) => base));
  const total = { amount: sum(accounts.map((account) => account.total)), currency: currency! };
  const settled = new Set(accounts.flatMap((account) => account.settled));
  const unchecked = new Set(accounts.flatMap((account) => account.unchecked));
  const start = statements.map(({ fromDate }) => fromDate).toSorted()[0]!;
  return {
    snapshot: {
      takenAt: settledAt(reportDate),
      accountIds: statements.map(({ accountId }) => accountId),
      positions: accounts.flatMap((account) => account.positions),
      reportedTotal: others.length === 0 ? total : undefined,
      warnings: [
        ...(settled.size > 0
          ? [`期货和差价合约只计盈亏，不单独列出：${[...settled].join("、")}。`]
          : []),
        ...(unchecked.size > 0
          ? [
              `分红和利息没有明细。请在 Flex Query 的 Cash Transactions 里勾选 ${[...unchecked].join("、")}，下次更新会补上。`,
            ]
          : []),
      ],
    },
    cashFlows: accounts.flatMap((account) => account.cashFlows),
    incomes: unchecked.size > 0 ? undefined : accounts.flatMap((account) => account.incomes),
    coveredSince: settledAt(addDays(start, -1)),
    days: funded
      ? [...new Set(navs.map((row) => row.reportDate).filter((day) => day >= funded))]
      : [],
  };
}
