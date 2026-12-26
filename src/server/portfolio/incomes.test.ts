import { expect, test } from "vite-plus/test";
import { writeIncomes } from "../accounts/snapshots";
import { Decimal } from "../decimal";
import type { ProviderIncome } from "../providers/types";
import { incomes, instruments } from "../db/schema";
import { getHoldings } from "./holdings";
import { getOverview } from "./overview";
import { present } from "./present";
import { at, createPortfolio, holding, stock, usd } from "./testing";

const apple = stock("AAPL", "苹果");

test("再次取到同一笔时只补上没有认出来的资产，其他内容不变，同一批里有重复的也能写入", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db } = portfolio;
  const account = await portfolio.connect("长桥", "recorded");
  await account.hold(at("2026-12-01"), [holding(apple, "10")]);
  const dividend: ProviderIncome = {
    externalId: "1",
    occurredAt: at("2026-12-05"),
    kind: "dividend",
    amount: new Decimal("20"),
    currency: "USD",
  };
  const write = async (items: ProviderIncome[]) => {
    await db.transaction((tx) => writeIncomes(tx, account.id, items));
    return db.select({ amount: incomes.amount, instrumentId: incomes.instrumentId }).from(incomes);
  };
  expect(await write([dividend])).toEqual([{ amount: "20", instrumentId: null }]);

  const known = { ...dividend, amount: new Decimal("99"), instrument: apple };
  const all = await db.select().from(instruments);
  const appleId = all.find(({ symbol }) => symbol === "AAPL")!.id;
  const linked = [{ amount: "20", instrumentId: appleId }];
  expect(await write([known, known])).toEqual(linked);
  // 认出来以后不会再被清空。
  expect(await write([dividend])).toEqual(linked);
});

test("分红、利息和手续费从账户差额里分出来，剩下的是买卖价差，合计不变", async () => {
  const portfolio = await createPortfolio("2026-12-10");
  const { db, deps } = portfolio;
  const account = await portfolio.connect("长桥", "recorded");
  await account.hold(at("2026-12-01"), [holding(apple, "10"), holding(usd, "1000")]);
  // 90 买入 1 股，当天收盘 100，价差赚 10。收到分红 20，扣税 6，利息 -3，手续费 -1。
  await account.hold(at("2026-12-10"), [holding(apple, "11"), holding(usd, "920")]);
  await portfolio.setPrices(apple, { "2026-12-01": "100" });
  await account.recompute();
  const item = (
    kind: ProviderIncome["kind"],
    amount: string,
    day: string,
    currency = "USD",
  ): ProviderIncome => ({
    externalId: `${kind} ${day}`,
    occurredAt: at(day),
    kind,
    amount: new Decimal(amount),
    currency,
  });
  await db.transaction((tx) =>
    writeIncomes(tx, account.id, [
      { ...item("dividend", "20", "2026-12-05"), instrument: apple },
      item("tax", "-6", "2026-12-05"),
      item("interest", "-23.4", "2026-12-10", "HKD"),
      item("fee", "-1", "2026-12-10"),
      // 第一天的持仓已经包含，不算收益。
      item("dividend", "500", "2026-12-01"),
    ]),
  );

  const holdings = await db.transaction((tx) => getHoldings(tx, "USD"));
  const { leftover, total } = present(holdings, { hidden: false });
  expect(leftover.unassigned).toEqual([
    { label: "分红（税后）", gain: "14", dayGain: "0" },
    { label: "利息", gain: "-3", dayGain: "-3" },
    { label: "手续费", gain: "-1", dayGain: "-1" },
    // 今天的差额里还有 12 月 5 日的分红，因为到今天才更新持仓。
    { label: "买卖价差和其他", gain: "10", dayGain: "24" },
  ]);
  expect(total.gain).toBe("20");
  const overview = await getOverview(db, deps.findProvider, { currency: "USD", range: "all" });
  if (overview.state !== "ready") throw new Error("应该有数据");
  const parts = present(overview, { hidden: false }).attribution.unassigned;
  expect(parts.map(({ gain }) => gain)).toEqual(["14", "-3", "-1", "10"]);
});
