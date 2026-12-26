import { and, asc, eq, isNull } from "drizzle-orm";
import { expect, test, vi } from "vite-plus/test";
import { writePlatformCashFlows, writeSnapshot } from "../accounts/snapshots";
import type { Database } from "../db/client";
import {
  accounts,
  cashFlows,
  dailyValues,
  fxRates,
  instruments,
  prices,
  splits,
} from "../db/schema";
import { createTestDb } from "../db/testing";
import { Decimal } from "../decimal";
import { createMemoryProvider } from "../providers/testing";
import type { InstrumentRef, ProviderPosition } from "../providers/types";
import { getPerformance } from "./performance";
import { reconcile } from "./reconcile";
import { recomputeAccount, recomputeStale, type DayRange, type RecomputeDeps } from "./recompute";
import { markPriceChange } from "./stale";

const usd: InstrumentRef = { kind: "cash", symbol: "USD", name: "美元现金", currency: "USD" };
const hkd: InstrumentRef = { kind: "cash", symbol: "HKD", name: "港元现金", currency: "HKD" };
const apple: InstrumentRef = {
  kind: "stock",
  market: "US",
  symbol: "AAPL",
  name: "苹果",
  currency: "USD",
};
const bitcoin: InstrumentRef = { kind: "crypto", symbol: "BTC", name: "BTC", currency: "USD" };

/** 北京时间某天中午，默认是那天唯一的一次同步。 */
const noon = (day: string, time = "12:00") => new Date(`${day}T${time}:00+08:00`);

/** 默认今天是 12 月 10 日。汇率固定为 1 美元 = 7 元 = 7.8 港元。 */
async function setup(today = "2026-12-10") {
  vi.useFakeTimers({ now: noon(today, "20:00"), toFake: ["Date"] });
  const db = await createTestDb();
  await db.insert(fxRates).values([
    { date: "2026-11-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-11-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const { provider: recorded } = createMemoryProvider();
  const inferred = { ...recorded, id: "inferred", fetchCashFlows: undefined };
  const deps: RecomputeDeps = {
    db,
    findProvider: (id) => (id === "inferred" ? inferred : recorded),
  };

  async function createAccount(providerId: "inferred" | "memory" = "inferred") {
    const [row] = await db.insert(accounts).values({ providerId, name: "测试" }).returning();
    const id = row!.id;
    return {
      id,
      hold: (takenAt: Date, holdings: [InstrumentRef, string][]) =>
        saveSnapshot(
          id,
          takenAt,
          holdings.map(([instrument, quantity]) => ({
            instrument,
            quantity: new Decimal(quantity),
          })),
        ),
      holdAmount: (takenAt: Date, instrument: InstrumentRef, amount: string) =>
        saveSnapshot(id, takenAt, [
          { instrument, amount: new Decimal(amount), amountCurrency: instrument.currency },
        ]),
      record: (externalId: string, occurredAt: Date, instrument: InstrumentRef, amount: string) =>
        db.transaction((tx) =>
          writePlatformCashFlows(tx, id, [
            { externalId, occurredAt, instrument, amount: new Decimal(amount) },
          ]),
        ),
      recompute: (range: DayRange = { from: "0001-01-01" }) => recomputeAccount(deps, id, range),
      days: (currency: "USD" | "CNY" | "HKD" = "USD") => readDays(db, id, currency),
      flows: () => readFlows(db, id),
    };
  }

  const saveSnapshot = (accountId: number, takenAt: Date, positions: ProviderPosition[]) =>
    db.transaction((tx) => writeSnapshot(tx, { accountId, takenAt, source: "sync", positions }));

  const idOf = async ({ symbol, kind }: InstrumentRef) => {
    const [row] = await db
      .select()
      .from(instruments)
      .where(and(eq(instruments.symbol, symbol), eq(instruments.kind, kind)));
    return row!.id;
  };

  /** 写入收盘价，键是北京时间的日期。 */
  async function setPrices(instrument: InstrumentRef, closes: Record<string, string>) {
    const instrumentId = await idOf(instrument);
    for (const [date, price] of Object.entries(closes)) {
      const row = {
        instrumentId,
        date,
        price,
        currency: instrument.currency,
        source: "test",
        asOf: noon(date, "05:00"),
      };
      await db
        .insert(prices)
        .values(row)
        .onConflictDoUpdate({
          target: [prices.instrumentId, prices.date],
          targetWhere: eq(prices.isLatest, false),
          set: { price },
        });
    }
  }

  return { db, deps, createAccount, setPrices, idOf };
}

/** 每天一行：资产、净入金、收益。 */
async function readDays(db: Database, accountId: number, currency: "USD" | "CNY" | "HKD") {
  const rows = await db
    .select()
    .from(dailyValues)
    .where(and(eq(dailyValues.accountId, accountId), eq(dailyValues.currency, currency)))
    .orderBy(asc(dailyValues.date));
  const days = new Map<string, [Decimal, Decimal, Decimal]>();
  for (const row of rows) {
    const zero = new Decimal(0);
    const [value, netFlow, gain] = days.get(row.date) ?? [zero, zero, zero];
    days.set(row.date, [value.plus(row.value), netFlow.plus(row.netFlow), gain.plus(row.gain)]);
  }
  return Object.fromEntries([...days].map(([date, amounts]) => [date, amounts.join(" ")]));
}

async function readFlows(db: Database, accountId: number) {
  const rows = await db
    .select()
    .from(cashFlows)
    .where(eq(cashFlows.accountId, accountId))
    .orderBy(asc(cashFlows.date), asc(cashFlows.source));
  return rows.map(
    ({ date, amount, source, category }) => `${date} ${amount} ${source} ${category}`,
  );
}

test("第一次快照的金额是已有资产，之后的涨跌算收益", async () => {
  const { createAccount, setPrices } = await setup();
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "10"]]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "110", "2026-12-10": "105" });
  await account.recompute();
  expect(await account.days()).toEqual({
    "2026-12-08": "1000 1000 0",
    "2026-12-09": "1100 0 100",
    "2026-12-10": "1050 0 -50",
  });
  expect(await account.flows()).toEqual(["2026-12-08 1000 initial existing"]);
});

test("没有平台记录时，买卖抵消，手续费计入收益", async () => {
  const { createAccount, setPrices } = await setup("2026-12-09");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[usd, "5000"]]);
  // 用 1000 美元买入 10 股，手续费 2 美元。
  await account.hold(noon("2026-12-09"), [
    [usd, "3998"],
    [apple, "10"],
  ]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "100" });
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("4998 0 -2");
  expect(await account.flows()).toEqual(["2026-12-08 5000 initial existing"]);
});

test("抵消后剩下的超过成交额 1% 时算出入金", async () => {
  const { createAccount, setPrices } = await setup("2026-12-09");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[usd, "5000"]]);
  // 买入 1000 美元的股票，同时又存入 500 美元。
  await account.hold(noon("2026-12-09"), [
    [usd, "4500"],
    [apple, "10"],
  ]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "100" });
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("5500 500 0");
  expect((await account.flows())[1]).toBe("2026-12-09 500 inferred transfer");
});

test("加仓只算入金，不算盈利，当天的涨跌只按原来的数量算", async () => {
  const { createAccount, setPrices } = await setup("2026-12-09");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "10"]]);
  await account.hold(noon("2026-12-09"), [[apple, "15"]]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "120" });
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("1800 600 200");
});

test("平台提供记录时直接使用，分红自然计入收益", async () => {
  const { createAccount } = await setup("2026-12-10");
  const account = await createAccount("memory");
  await account.hold(noon("2026-12-08"), [[usd, "1000"]]);
  await account.record("deposit", noon("2026-12-09", "10:00"), usd, "300");
  await account.hold(noon("2026-12-09"), [[usd, "1300"]]);
  // 收到 5 美元分红，平台不会把它记成入金。
  await account.hold(noon("2026-12-10"), [[usd, "1305"]]);
  await account.recompute();
  expect(await account.days()).toEqual({
    "2026-12-08": "1000 1000 0",
    "2026-12-09": "1300 300 0",
    "2026-12-10": "1305 0 5",
  });
});

test("零点前到账、零点后才同步的钱，不产生假亏损和假盈利", async () => {
  const { createAccount } = await setup("2026-12-10");
  const account = await createAccount("memory");
  await account.hold(noon("2026-12-08"), [[usd, "1000"]]);
  await account.record("deposit", noon("2026-12-09", "23:50"), usd, "300");
  await account.hold(noon("2026-12-10", "00:30"), [[usd, "1300"]]);
  await account.recompute();
  expect(await account.days()).toEqual({
    "2026-12-08": "1000 1000 0",
    "2026-12-09": "1000 0 0",
    "2026-12-10": "1300 300 0",
  });
  // 只重算后面几天时，归属的日期不变。
  await account.recompute({ from: "2026-12-10" });
  expect((await account.days())["2026-12-10"]).toBe("1300 300 0");
});

test("接入当天的平台入金已经包含在第一次快照里，不重复计算", async () => {
  const { db, createAccount } = await setup("2026-12-08");
  const account = await createAccount("memory");
  await account.hold(noon("2026-12-08"), [[usd, "1000"]]);
  await account.record("deposit", noon("2026-12-08", "15:00"), usd, "300");
  await account.hold(noon("2026-12-08", "16:00"), [[usd, "1300"]]);
  await account.recompute();
  expect(await account.days()).toEqual({ "2026-12-08": "1300 1300 0" });
  const rows = await db.select().from(cashFlows);
  const total = rows.reduce((sum, row) => sum.plus(row.amount), new Decimal(0));
  expect(total.toString()).toBe("1300");
});

test("账户之间转账，合计为零", async () => {
  const { db, createAccount, setPrices } = await setup("2026-12-09");
  const [from, to] = [await createAccount("memory"), await createAccount("memory")];
  await from.hold(noon("2026-12-08"), [[bitcoin, "2"]]);
  await to.hold(noon("2026-12-08"), [[bitcoin, "1"]]);
  await setPrices(bitcoin, { "2026-12-08": "50000", "2026-12-09": "52000" });
  await from.record("withdraw", noon("2026-12-09", "10:00"), bitcoin, "-0.5");
  await to.record("deposit", noon("2026-12-09", "10:10"), bitcoin, "0.5");
  await from.hold(noon("2026-12-09"), [[bitcoin, "1.5"]]);
  await to.hold(noon("2026-12-09"), [[bitcoin, "1.5"]]);
  await from.recompute();
  await to.recompute();
  expect((await from.days())["2026-12-09"]).toBe("78000 -26000 4000");
  expect((await to.days())["2026-12-09"]).toBe("78000 26000 2000");
  const total = await getPerformance(db, "USD", "2026-12-08");
  expect(total).toMatchObject({ opening: "150000", netFlow: "0", gain: "6000", closing: "156000" });
});

test("推算的入金可以改记为收益，重算后保留归类", async () => {
  const { db, createAccount } = await setup("2026-12-10");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[usd, "1000"]]);
  await account.hold(noon("2026-12-09"), [[usd, "1050"]]);
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("1050 50 0");
  await db
    .update(cashFlows)
    .set({ category: "income", corrected: true })
    .where(eq(cashFlows.source, "inferred"));
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("1050 0 50");
  expect((await account.flows())[1]).toBe("2026-12-09 50 inferred income");
});

test("DeFi 按每项代币和负债计算，追加存款不算盈利", async () => {
  const { createAccount, setPrices } = await setup("2026-12-09");
  const account = await createAccount();
  // 存入 10000 美元，借出 0.1 BTC。
  await account.hold(noon("2026-12-08"), [
    [usd, "10000"],
    [bitcoin, "-0.1"],
  ]);
  await account.hold(noon("2026-12-09"), [
    [usd, "12000"],
    [bitcoin, "-0.1"],
  ]);
  await setPrices(bitcoin, { "2026-12-08": "50000", "2026-12-09": "51000" });
  await account.recompute();
  // 借的币涨了，亏 100；追加的 2000 是入金。
  expect((await account.days())["2026-12-09"]).toBe("6900 2000 -100");
});

test("先换算再计算，不同显示货币的收益不同", async () => {
  const { db, createAccount } = await setup("2026-12-09");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[hkd, "7800"]]);
  await db.insert(fxRates).values([
    { date: "2026-12-09", currency: "HKD", perUsd: "7.5", source: "test" },
    { date: "2026-12-09", currency: "CNY", perUsd: "6.6", source: "test" },
  ]);
  await account.recompute();
  expect((await account.days("HKD"))["2026-12-09"]).toBe("7800 0 0");
  expect((await account.days("USD"))["2026-12-09"]).toBe("1040 0 40");
  expect((await account.days("CNY"))["2026-12-09"]).toBe("6864 0 -136");
});

test("只有金额的资产，金额变化算入金，可以改记为收益", async () => {
  const { createAccount } = await setup("2026-12-09");
  const account = await createAccount();
  const product: InstrumentRef = {
    kind: "fund",
    market: "CUSTOM",
    symbol: "p1",
    name: "理财",
    currency: "CNY",
  };
  await account.holdAmount(noon("2026-12-08"), product, "70000");
  await account.holdAmount(noon("2026-12-09"), product, "70700");
  await account.recompute();
  expect((await account.days("CNY"))["2026-12-09"]).toBe("70700 700 0");
});

test("拆股不产生假亏损，不管数量有没有跟着更新", async () => {
  const { db, createAccount, setPrices, idOf } = await setup("2026-12-10");
  const [manual, synced] = [await createAccount(), await createAccount()];
  await manual.hold(noon("2026-12-08"), [[apple, "10"]]);
  await synced.hold(noon("2026-12-08"), [[apple, "10"]]);
  // 12 月 9 日晚开盘时 1 拆 10，10 日早收盘。券商在 10 日中午已经更新数量。
  await db.insert(splits).values({
    instrumentId: await idOf(apple),
    effectiveAt: noon("2026-12-09", "22:30"),
    ratio: "10",
  });
  await synced.hold(noon("2026-12-10"), [[apple, "100"]]);
  await setPrices(apple, { "2026-12-08": "1000", "2026-12-09": "1000", "2026-12-10": "101" });
  for (const account of [manual, synced]) {
    await account.recompute();
    expect(await account.days()).toEqual({
      "2026-12-08": "10000 10000 0",
      "2026-12-09": "10000 0 0",
      "2026-12-10": "10100 0 100",
    });
  }
});

test("当天用最新价，过去的日子用收盘价", async () => {
  const { db, createAccount, setPrices, idOf } = await setup("2026-12-09");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "1"]]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "110" });
  await db.insert(prices).values({
    instrumentId: await idOf(apple),
    date: "2026-12-09",
    price: "115",
    currency: "USD",
    source: "test",
    isLatest: true,
    asOf: noon("2026-12-09", "19:59"),
  });
  await account.recompute();
  expect((await account.days())["2026-12-09"]).toBe("115 0 15");

  // 过了零点，前一天按收盘价重新结算，盘中的部分归到新的一天。
  vi.setSystemTime(noon("2026-12-10", "00:10"));
  await recomputeStale({ db, findProvider: () => createMemoryProvider().provider });
  expect(await account.days()).toMatchObject({
    "2026-12-09": "110 0 10",
    "2026-12-10": "115 0 5",
  });
});

test("价格晚到时，之前的日子也用它估值，不算成盈利", async () => {
  const { db, deps, createAccount, setPrices, idOf } = await setup("2026-12-10");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "1"]]);
  await account.recompute();
  expect(await account.days()).toEqual({});
  await setPrices(apple, { "2026-12-10": "100" });
  const id = await idOf(apple);
  await db.transaction((tx) => markPriceChange(tx, id, "2026-12-10"));
  await recomputeStale(deps);
  expect(await account.days()).toEqual({
    "2026-12-08": "100 100 0",
    "2026-12-09": "100 0 0",
    "2026-12-10": "100 0 0",
  });
});

test("修改历史数据后，只重算受影响的日期", async () => {
  const { db, deps, createAccount, setPrices, idOf } = await setup("2026-12-10");
  const account = await createAccount();
  await account.hold(noon("2026-12-01"), [[apple, "1"]]);
  await account.hold(noon("2026-12-06"), [[apple, "3"]]);
  const closes = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [
      `2026-12-${String(i + 1).padStart(2, "0")}`,
      String(100 + i),
    ]),
  );
  await setPrices(apple, closes);
  await account.recompute();
  const readIds = async () =>
    new Map((await db.select().from(dailyValues)).map((row) => [row.id, row.date]));
  const changedDays = async (before: Map<number, string>) => {
    const after = await readIds();
    return [...new Set([...after].filter(([id]) => !before.has(id)).map(([, day]) => day))].sort();
  };

  // 补录 12 月 3 日的快照，影响到 6 日的下一份快照为止。
  let before = await readIds();
  await account.hold(noon("2026-12-03"), [[apple, "2"]]);
  await account.recompute({ from: "2026-12-03", to: "2026-12-06" });
  expect(await changedDays(before)).toEqual([
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
    "2026-12-06",
  ]);

  // 更正 9 日的收盘价，8 日以前的不动。
  before = await readIds();
  await setPrices(apple, { "2026-12-09": "200" });
  const id = await idOf(apple);
  await db.transaction((tx) => markPriceChange(tx, id, "2026-12-09"));
  await recomputeStale(deps);
  expect(await changedDays(before)).toEqual(["2026-12-08", "2026-12-09", "2026-12-10"]);

  // 分段重算的结果和整体重算一致。
  const partial = await account.days();
  await account.recompute();
  expect(await account.days()).toEqual(partial);
});

test("任意时间段都满足：期初 + 净入金 + 收益 = 期末", async () => {
  const { db, createAccount, setPrices } = await setup("2026-12-10");
  // 固定种子的随机数，失败时可以重现。
  let seed = 20261224;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const days = Array.from({ length: 40 }, (_, i) =>
    new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10),
  );
  for (const kind of ["inferred", "memory"] as const) {
    const account = await createAccount(kind);
    for (const [index, day] of days.entries()) {
      if (index > 0 && random() < 0.5) continue;
      const quantity = (scale: number) => (random() * scale).toFixed(7);
      await account.hold(noon(day), [
        [apple, quantity(50)],
        [bitcoin, quantity(0.3)],
        [hkd, quantity(90000)],
        [usd, `-${quantity(5000)}`],
      ]);
      if (kind === "memory" && random() < 0.4) {
        await account.record(`flow-${index}`, noon(day, "09:00"), bitcoin, quantity(0.1));
      }
    }
  }
  for (const [instrument, base] of [
    [apple, 200],
    [bitcoin, 50000],
  ] as const) {
    await setPrices(
      instrument,
      Object.fromEntries(days.map((day) => [day, (base * (0.8 + random() * 0.4)).toFixed(5)])),
    );
  }
  for (const [index, day] of days.entries()) {
    if (index === 0) continue;
    await db.insert(fxRates).values([
      { date: day, currency: "CNY", perUsd: (6.5 + random()).toFixed(4), source: "test" },
      { date: day, currency: "HKD", perUsd: (7.7 + random() / 5).toFixed(4), source: "test" },
    ]);
  }
  for (const { id } of await db.select().from(accounts)) {
    await recomputeAccount(
      { db, findProvider: (provider) => ({ ...createMemoryProvider().provider, id: provider }) },
      id,
      { from: "0001-01-01" },
    );
  }
  for (const currency of ["USD", "CNY", "HKD"] as const) {
    for (let i = 0; i < 25; i += 1) {
      const baseline = days[Math.floor(random() * days.length)]!;
      const result = (await getPerformance(db, currency, baseline))!;
      const total = Decimal.sum(result.opening, result.netFlow, result.existing, result.gain);
      expect(total.toString()).toBe(result.closing);
      expect(result.points.at(-1)).toMatchObject({ date: "2026-12-10", value: result.closing });
    }
  }
  // 单个资产也满足同样的关系。
  const rows = await db
    .select()
    .from(dailyValues)
    .where(eq(dailyValues.currency, "CNY"))
    .orderBy(asc(dailyValues.date));
  const last = new Map<string, Decimal>();
  for (const row of rows) {
    const key = `${row.accountId} ${row.instrumentId}`;
    const expected = (last.get(key) ?? new Decimal(0)).plus(row.netFlow).plus(row.gain);
    expect(expected.toString()).toBe(row.value);
    last.set(key, expected);
  }
});

test("收益率按日连乘，不受出入金影响", async () => {
  const { db, createAccount, setPrices } = await setup("2026-12-10");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "10"]]);
  await account.hold(noon("2026-12-09"), [[apple, "30"]]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "110", "2026-12-10": "99" });
  await account.recompute();
  const result = await getPerformance(db, "USD");
  // 先涨 10%，再跌 10%。
  expect(result).toMatchObject({
    rate: "-0.01",
    gain: "-230",
    netFlow: "2200",
    from: "2026-12-08",
  });
  expect(result!.points.map((point) => point.principal)).toEqual(["1000", "3200", "3200"]);
  expect(result!.points.map((point) => point.rate)).toEqual(["0", "0.1", "-0.01"]);
  // 从最高点跌了 10%，不是从期初算的 1%。
  expect(result!.points.map((point) => point.drawdown)).toEqual(["0", "0", "-0.1"]);
  expect(result!.maxDrawdown).toBe("-0.1");
});

test("没有数据时返回空", async () => {
  const { db } = await setup();
  expect(await getPerformance(db, "USD")).toBeUndefined();
});

test("和平台总额相差超过 1% 时提醒", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { db, createAccount } = await setup("2026-12-08");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[usd, "1000"]]);
  await account.recompute();
  const check = async (reportedTotal: string, reportedCurrency = "USD") => {
    await db
      .update(accounts)
      .set({ reportedTotal, reportedCurrency, warnings: ["key 带有交易权限"] });
    await reconcile(db, account.id);
    return (await db.select().from(accounts))[0]!.warnings;
  };
  expect(await check("1009")).toEqual(["key 带有交易权限"]);
  expect(await check("7050", "CNY")).toEqual(["key 带有交易权限"]);
  expect(await check("1200")).toEqual(["key 带有交易权限", expect.stringContaining("$1,200")]);
});

test("持有美股时，只在常规交易时段和平台总额核对", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { db, createAccount, setPrices, idOf } = await setup("2026-12-08");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "10"]]);
  await setPrices(apple, { "2026-12-08": "100" });
  const instrumentId = await idOf(apple);
  const latest = { instrumentId, price: "100", currency: "USD", source: "test", isLatest: true };
  const check = async (now: string, pricedAt: string) => {
    vi.setSystemTime(new Date(now));
    await db.delete(prices).where(eq(prices.isLatest, true));
    await db.insert(prices).values({ ...latest, date: "2026-12-08", asOf: new Date(pricedAt) });
    await account.recompute();
    await db.update(accounts).set({ reportedTotal: "980", reportedCurrency: "USD", warnings: [] });
    await reconcile(db, account.id);
    return (await db.select().from(accounts))[0]!.warnings;
  };
  const mismatch = [expect.stringContaining("$980")];
  // 纽约时间 10:00，在盘中。
  expect(await check("2026-12-08T15:00:00Z", "2026-12-08T14:50:00Z")).toEqual(mismatch);
  // 盘前和盘后。
  expect(await check("2026-12-08T14:00:00Z", "2026-12-07T21:00:00Z")).toEqual([]);
  expect(await check("2026-12-08T21:30:00Z", "2026-12-08T21:00:00Z")).toEqual([]);
  // 周六，以及圣诞节。
  expect(await check("2026-12-12T15:00:00Z", "2026-12-11T21:00:00Z")).toEqual([]);
  expect(await check("2026-12-25T15:00:00Z", "2026-12-24T21:00:00Z")).toEqual([]);
});

test("清仓后资产归零，账户差额行只在需要时出现", async () => {
  const { db, createAccount, setPrices } = await setup("2026-12-10");
  const account = await createAccount();
  await account.hold(noon("2026-12-08"), [[apple, "10"]]);
  await account.hold(noon("2026-12-09"), [[usd, "1100"]]);
  await setPrices(apple, { "2026-12-08": "100", "2026-12-09": "110", "2026-12-10": "500" });
  await account.recompute();
  expect(await account.days()).toEqual({
    "2026-12-08": "1000 1000 0",
    "2026-12-09": "1100 0 100",
    "2026-12-10": "1100 0 0",
  });
  // 只有接入那天，记下已有的资产是多少。
  const rest = await db.select().from(dailyValues).where(isNull(dailyValues.instrumentId));
  expect(rest.map(({ date, currency, existing }) => [date, currency, existing])).toEqual([
    ["2026-12-08", "USD", "1000"],
    ["2026-12-08", "CNY", "7000"],
    ["2026-12-08", "HKD", "7800"],
  ]);
});
