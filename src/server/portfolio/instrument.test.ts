import { eq } from "drizzle-orm";
import { expect, test } from "vite-plus/test";
import { writeIncomes } from "../accounts/snapshots";
import { instruments, splits } from "../db/schema";
import { Decimal } from "../decimal";
import { getInstrument, withoutInstrumentQuantities } from "./instrument";
import { present } from "./present";
import type { Range } from "./ranges";
import { at, coin, createPortfolio, holding, stock, usd } from "./testing";

const apple = stock("AAPL", "苹果");
const ether = coin("ETH");

type Portfolio = Awaited<ReturnType<typeof createPortfolio>>;
async function read({ db }: Portfolio, symbol: string, range: Range = "all", scope?: number[]) {
  const [row] = await db.select().from(instruments).where(eq(instruments.symbol, symbol));
  const detail = await db.transaction((tx) =>
    getInstrument(tx, "USD", { id: row!.id, range }, scope),
  );
  return detail && present(detail, { hidden: false });
}

test("合并几个账户，拆股不算买卖，价格按现在的股数换算", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db } = portfolio;
  const [first, second] = [
    await portfolio.connect("甲", "recorded"),
    await portfolio.connect("乙", "recorded"),
  ];
  await first.hold(at("2026-12-01"), [holding(apple, "10"), holding(usd, "1000")]);
  await second.hold(at("2026-12-01"), [holding(apple, "5")]);
  // 12 月 4 日 1 股拆成 4 股。
  await first.hold(at("2026-12-05"), [holding(apple, "40"), holding(usd, "1000")]);
  // 加仓 8 股，另有 2 股转到乙。
  await first.hold(at("2026-12-08"), [holding(apple, "46"), holding(usd, "200")]);
  await second.hold(at("2026-12-08"), [holding(apple, "22")]);
  // 乙全部卖出。
  await second.hold(at("2026-12-10"), [holding(usd, "2200")]);
  await portfolio.setPrices(apple, {
    "2026-12-01": "400",
    "2026-12-03": "420",
    "2026-12-05": "100",
    "2026-12-10": "110",
  });
  const [row] = await db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
  await db
    .insert(splits)
    .values({ instrumentId: row!.id, effectiveAt: at("2026-12-04", "22:30"), ratio: "4" });
  await first.recompute();
  await second.recompute();
  await db.transaction((tx) =>
    writeIncomes(tx, first.id, [
      {
        externalId: "1",
        occurredAt: at("2026-12-06"),
        kind: "dividend",
        amount: new Decimal("12"),
        currency: "USD",
        instrument: apple,
      },
    ]),
  );

  const detail = (await read(portfolio, "AAPL"))!;
  expect(detail).toMatchObject({
    name: "苹果",
    symbol: "AAPL",
    category: "美股",
    quantity: "46",
    value: "5060",
    price: { value: "110", currency: "USD" },
    dividends: "12",
    places: [{ accountName: "甲", quantity: "46", value: "5060" }],
  });
  expect(detail.prices).toEqual([
    { date: "2026-12-01", price: "100" },
    { date: "2026-12-03", price: "105" },
    { date: "2026-12-05", price: "100" },
    { date: "2026-12-10", price: "110" },
  ]);
  const text = detail.changes.map(({ date, change, quantity, isInitial }) => [
    date,
    change,
    quantity,
    isInitial,
  ]);
  expect(text).toEqual([
    ["2026-12-10", "-22", "46", false],
    ["2026-12-08", "8", "68", false],
    ["2026-12-01", "15", "15", true],
  ]);
  // 各账户的收益，加上已经卖掉的，等于合计。
  expect(detail.gain).toBe("680");
  expect(detail.values.at(0)).toEqual({ date: "2026-12-01", value: "6000" });

  // 只看乙时，已经清仓，但走势和变化仍然可以看。
  const cleared = (await read(portfolio, "AAPL", "all", [second.id]))!;
  expect(cleared).toMatchObject({ value: "0", quantity: null, places: [] });
  expect(cleared.values.at(-1)).toEqual({ date: "2026-12-10", value: "0" });
  expect(cleared.changes).toHaveLength(3);
});

test("DeFi 仓位里的也算，存入和取出不算变化，零头不列出来", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const wallet = await portfolio.connect("钱包");
  const pool = (quantity: string) => ({
    ...holding(ether, quantity),
    group: { key: "aave", name: "Aave V3" },
  });
  await wallet.hold(at("2026-12-01"), [holding(ether, "3")]);
  await wallet.hold(at("2026-12-05"), [holding(ether, "1"), pool("2")]);
  await wallet.hold(at("2026-12-06"), [holding(ether, "1"), pool("2.0001")]);
  await wallet.hold(at("2026-12-08"), [holding(ether, "2"), pool("2.0001")]);
  await portfolio.setPrices(ether, { "2026-12-01": "3000" });
  await wallet.recompute();
  const detail = (await read(portfolio, "ETH"))!;
  expect(detail.places.map(({ group, quantity }) => [group, quantity])).toEqual([
    ["Aave V3", "2.0001"],
    [null, "2"],
  ]);
  expect(detail.changes.map(({ date, change }) => [date, change])).toEqual([
    ["2026-12-08", "1"],
    ["2026-12-01", "3"],
  ]);
});

test("隐藏金额时去掉数量，没有持有过的返回空", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const [account, other] = [await portfolio.connect("甲"), await portfolio.connect("乙")];
  await account.hold(at("2026-12-08"), [holding(apple, "12.345")]);
  await other.hold(at("2026-12-08"), [holding(usd, "1")]);
  await portfolio.setPrices(apple, { "2026-12-08": "100" });
  await account.recompute();
  await other.recompute();
  const [row] = await portfolio.db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
  const detail = await portfolio.db.transaction((tx) =>
    getInstrument(tx, "USD", { id: row!.id, range: "all" }),
  );
  const hidden = JSON.stringify(present(withoutInstrumentQuantities(detail!), { hidden: true }));
  expect(hidden).not.toContain("12.345");
  expect(hidden).not.toContain("1234.5");
  expect(await read(portfolio, "AAPL", "all", [other.id])).toBeUndefined();
});
