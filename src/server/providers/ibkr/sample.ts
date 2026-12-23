/** 只用于测试。按官方手册的字段手写的报表，两个子账户，没有真实数据。 */

type Row = Record<string, string>;
export type Sections = Record<string, string | undefined>;

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

export function xml(tag: string, attributes: Row = {}, children = "") {
  const pairs = Object.entries(attributes).map(([name, value]) => ` ${name}="${escape(value)}"`);
  return `<${tag}${pairs.join("")}>${children}</${tag}>`;
}

export const cashRow = (currency: string, endingCash: string, more: Row = {}) =>
  xml("CashReportCurrency", {
    currency,
    levelOfDetail: currency === "BASE_SUMMARY" ? "BaseCurrency" : "Currency",
    depositWithdrawals: "0",
    endingCash,
    ...more,
  });

const contract = { assetCategory: "STK", currency: "USD", listingExchange: "NASDAQ" };

export const position = (symbol: string, row: Row) =>
  xml("OpenPosition", {
    ...contract,
    symbol,
    description: `${symbol} 名称`,
    multiplier: "1",
    reportDate: "20261223",
    levelOfDetail: "SUMMARY",
    ...row,
  });

export const cashTransaction = (type: string, row: Row) =>
  xml("CashTransaction", {
    type,
    currency: "USD",
    reportDate: "20261223",
    levelOfDetail: "DETAIL",
    ...row,
  });

export const transfer = (row: Row) =>
  xml("Transfer", {
    ...contract,
    symbol: "--",
    description: "--",
    multiplier: "1",
    reportDate: "20261223",
    quantity: "0",
    cashTransfer: "0",
    levelOfDetail: "TRANSFER",
    ...row,
  });

export const nav = (reportDate: string, row: Row) =>
  xml("EquitySummaryByReportDateInBase", {
    reportDate,
    cash: "0",
    stock: "0",
    options: "0",
    commodities: "0",
    bonds: "0",
    notes: "0",
    interestAccruals: "0",
    dividendAccruals: "0",
    ...row,
  });

export function statement(accountId: string, sections: Sections, header: Row = {}) {
  const body = Object.entries(sections).map(([tag, rows]) =>
    rows === undefined
      ? ""
      : tag === "AccountInformation"
        ? xml(tag, { currency: rows })
        : xml(tag, {}, rows),
  );
  const attributes = {
    accountId,
    fromDate: "20251224",
    toDate: "20261223",
    period: "Last365CalendarDays",
    whenGenerated: "20261224;003000",
    ...header,
  };
  return xml("FlexStatement", attributes, body.join(""));
}

export const report = (...statements: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${xml(
    "FlexQueryResponse",
    { queryName: "tickfolio", type: "AF" },
    xml("FlexStatements", { count: String(statements.length) }, statements.join("")),
  )}`;

/** 报表用的汇率。 */
export const rates: Record<string, string> = { USD: "1", HKD: "0.128", CNY: "0.14" };

/** 保证金账户：美元融资，另有港元和离岸人民币。 */
export const margin: Sections = {
  AccountInformation: "USD",
  EquitySummaryInBase: [
    nav("20261222", { cash: "-4860.25", stock: "31000", total: "26139.75" }),
    nav("20261223", {
      cash: "-2300.25",
      stock: "31933.8",
      options: "1635",
      bonds: "9850",
      interestAccruals: "-12.34",
      dividendAccruals: "17.71",
      total: "41123.92",
    }),
  ].join(""),
  CashReport: [
    cashRow("BASE_SUMMARY", "-2300.25", { depositWithdrawals: "2560" }),
    cashRow("USD", "-5000.25"),
    cashRow("HKD", "20000", { depositWithdrawals: "20000" }),
    cashRow("CNH", "1000"),
  ].join(""),
  OpenPositions: [
    position("AAPL", { position: "50", markPrice: "228.1", positionValue: "11405" }),
    ...["20", "30"].map((lot) =>
      position("AAPL", {
        position: lot,
        markPrice: "228.1",
        positionValue: "0",
        levelOfDetail: "LOT",
      }),
    ),
    position("BRK B", {
      listingExchange: "NYSE",
      position: "3",
      markPrice: "468",
      positionValue: "1404",
    }),
    position("700", {
      currency: "HKD",
      listingExchange: "SEHK",
      position: "200",
      markPrice: "512",
      positionValue: "102400",
    }),
    position("600519", {
      currency: "CNH",
      listingExchange: "SEHKNTL",
      position: "10",
      markPrice: "1480",
      positionValue: "14800",
    }),
    position("VWRA", {
      listingExchange: "LSEETF",
      subCategory: "ETF",
      position: "30",
      markPrice: "131.52",
      positionValue: "3945.6",
    }),
    position("AAPL  270115C00250000", {
      assetCategory: "OPT",
      listingExchange: "CBOE",
      multiplier: "100",
      position: "2",
      markPrice: "9.8",
      positionValue: "1960",
    }),
    position("AAPL  270115P00200000", {
      assetCategory: "OPT",
      listingExchange: "CBOE",
      multiplier: "100",
      position: "-1",
      markPrice: "3.25",
      positionValue: "-325",
    }),
    position("T 4 1/8 11/15/32", {
      assetCategory: "BOND",
      listingExchange: "",
      position: "10000",
      markPrice: "98.5",
      positionValue: "9850",
    }),
    position("ESH7", {
      assetCategory: "FUT",
      listingExchange: "CME",
      multiplier: "50",
      position: "1",
      markPrice: "6900",
      positionValue: "345000",
    }),
  ].join(""),
  CashTransactions: [
    cashTransaction("Deposits/Withdrawals", {
      currency: "HKD",
      amount: "20000",
      dateTime: "20261222;203000",
      transactionID: "9001",
    }),
    cashTransaction("Deposits/Withdrawals", {
      currency: "HKD",
      amount: "20000",
      levelOfDetail: "SUMMARY",
      transactionID: "",
    }),
    cashTransaction("Deposits/Withdrawals", {
      amount: "-300",
      reportDate: "20261210",
      transactionID: "9002",
    }),
    cashTransaction("Dividends", { amount: "12.5", transactionID: "9003" }),
    cashTransaction("Withholding Tax", { amount: "-3.75", transactionID: "9004" }),
    cashTransaction("Broker Interest Paid", { amount: "-21.4", transactionID: "9005" }),
    cashTransaction("Other Fees", { amount: "-4.5", transactionID: "9006" }),
  ].join(""),
  Transfers: [
    transfer({ symbol: "AAPL", type: "INTERNAL", quantity: "-10", transactionID: "9100" }),
    transfer({
      assetCategory: "CASH",
      type: "INTERNAL",
      cashTransfer: "-800",
      transactionID: "9101",
    }),
    transfer({
      symbol: "BRK B",
      listingExchange: "NYSE",
      type: "ACATS",
      quantity: "3",
      transactionID: "9102",
    }),
  ].join(""),
};

export const second: Sections = {
  AccountInformation: "USD",
  EquitySummaryInBase: nav("20261223", { cash: "800", stock: "2281", total: "3081" }),
  CashReport: cashRow("BASE_SUMMARY", "800") + cashRow("USD", "800"),
  OpenPositions: position("AAPL", {
    position: "10",
    markPrice: "228.1",
    positionValue: "2281",
  }),
  CashTransactions: "",
  Transfers: [
    transfer({ symbol: "AAPL", type: "INTERNAL", quantity: "10", transactionID: "9100" }),
    transfer({
      assetCategory: "CASH",
      type: "INTERNAL",
      cashTransfer: "800",
      transactionID: "9101",
    }),
  ].join(""),
};

export const sampleReport = report(statement("U1111111", margin), statement("U2222222", second));

export const accepted = xml(
  "FlexStatementResponse",
  { timestamp: "24 December, 2026 12:30 AM EST" },
  `<Status>Success</Status><ReferenceCode>1234567890</ReferenceCode><url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</url>`,
);

export const failed = (code: string) =>
  xml(
    "FlexStatementResponse",
    { timestamp: "24 December, 2026 12:30 AM EST" },
    `<Status>Fail</Status><ErrorCode>${code}</ErrorCode><ErrorMessage>官方说明</ErrorMessage>`,
  );
