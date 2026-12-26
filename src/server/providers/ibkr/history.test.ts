import { randomBytes } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  dueBackfills,
  findGaps,
  requestBackfill,
  runBackfill,
  stopBackfill,
} from "../../accounts/backfill";
import { connectAccount, reconnectAccount, syncAccount, type SyncDeps } from "../../accounts/sync";
import { addDays, toDay } from "../../calendar";
import {
  accounts,
  backfills,
  cashFlows,
  dailyValues,
  fxRates,
  instruments,
  prices,
  snapshots,
} from "../../db/schema";
import { createTestDb } from "../../db/testing";
import { Decimal } from "../../decimal";
import { getOverview } from "../../portfolio/overview";
import { recomputeStale } from "../../portfolio/recompute";
import { getProvider } from "../registry";
import { createContext } from "../testing";
import type { HistoryDay } from "../types";
import { downloadReport } from "./flex";
import { ibkr } from "./index";
import { settledAt } from "./report";
import {
  accepted,
  cashRow,
  cashTransaction,
  failed,
  nav,
  position,
  report,
  statement,
} from "./sample";

/** 等待时只推进假时钟，不真的等。 */
vi.mock("node:timers/promises", () => ({
  setTimeout: async (delay: number, _value: unknown, { signal }: { signal: AbortSignal }) => {
    signal.throwIfAborted();
    vi.setSystemTime(Date.now() + delay);
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
});

interface Day {
  date: string;
  cash: Decimal;
  shares: Decimal;
  price: Decimal;
  deposit: Decimal;
  dividend: Decimal;
}

const isWeekday = (date: string) => ![0, 6].includes(new Date(date).getUTCDay());

/** 随机买卖、入金和分红的一段历史。种子固定，失败时可以重现。 */
function simulate(from: string, to: string, seed = 20261224) {
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const days: Day[] = [];
  let [cash, shares, price] = [new Decimal(5000), new Decimal(10), new Decimal(200)];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    if (!isWeekday(date)) continue;
    price = price.times(0.97 + random() * 0.06).toDecimalPlaces(2);
    const traded = random() < 0.4 ? Math.round(random() * 8 - 4) : 0;
    const deposit = new Decimal(random() < 0.2 ? Math.round(random() * 3000 - 1000) : 0);
    const dividend = new Decimal(random() < 0.1 ? 12.5 : 0);
    shares = shares.plus(traded);
    cash = cash.minus(price.times(traded)).plus(deposit).plus(dividend);
    days.push({ date, cash, shares, price, deposit, dividend });
  }
  return days;
}

const compact = (date: string) => date.replaceAll("-", "");
const dashed = (date: string) => date.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");

/** 按请求的日期给出报表的 IBKR。没有指定日期时，给出到现在为止的最近 365 天。 */
function createIbkr(days: Day[]) {
  const state = {
    ignoresDates: false,
    /** 返回错误码时，这次请求失败。 */
    failWith: undefined as
      | ((range: { from: string; to: string }) => string | undefined)
      | undefined,
  };
  const ranges: { from: string; to: string }[] = [];
  const times: number[] = [];

  function render(from: string, to: string, period: string) {
    const covered = days.filter(({ date }) => date >= from && date <= to);
    const last = covered.at(-1);
    const total = (day: Day) => day.cash.plus(day.shares.times(day.price));
    const deposits = covered.filter(({ deposit }) => !deposit.isZero());
    const deposited = Decimal.sum(0, ...deposits.map(({ deposit }) => deposit)).toString();
    const worth = last ? last.shares.times(last.price).toString() : "0";
    const rows = {
      AccountInformation: "USD",
      EquitySummaryInBase: covered
        .map((day) =>
          nav(compact(day.date), {
            cash: day.cash.toString(),
            stock: day.shares.times(day.price).toString(),
            total: total(day).toString(),
          }),
        )
        .join(""),
      CashReport: last
        ? cashRow("USD", last.cash.toString(), { depositWithdrawals: deposited })
        : "",
      OpenPositions:
        last && !last.shares.isZero()
          ? position("AAPL", {
              position: last.shares.toString(),
              markPrice: last.price.toString(),
              positionValue: worth,
            })
          : "",
      CashTransactions: deposits
        .map(({ date, deposit }) =>
          cashTransaction("Deposits/Withdrawals", {
            amount: deposit.toString(),
            reportDate: compact(date),
            transactionID: date,
          }),
        )
        .concat(
          covered
            .filter(({ dividend }) => !dividend.isZero())
            .map(({ date, dividend }) =>
              cashTransaction("Dividends", {
                amount: dividend.toString(),
                reportDate: compact(date),
                transactionID: `D${date}`,
              }),
            ),
        )
        .join(""),
      Transfers: "",
    };
    return report(statement("U1", rows, { fromDate: compact(from), toDate: compact(to), period }));
  }

  let prepared = "";
  const fetchMock = async (input: URL | RequestInfo) => {
    const url = new URL(input as URL);
    times.push(Date.now());
    if (url.pathname.endsWith("GetStatement")) return new Response(prepared);
    const [fd, td] = ["fd", "td"].map((name) => url.searchParams.get(name));
    const newest = days.findLast(({ date }) => settledAt(date).getTime() <= Date.now())!.date;
    if (!fd || !td || state.ignoresDates) {
      prepared = render(addDays(newest, -364), newest, "Last365CalendarDays");
    } else {
      const range = { from: dashed(fd), to: dashed(td) };
      ranges.push(range);
      const code = state.failWith?.(range);
      if (code) return new Response(failed(code));
      prepared = render(range.from, range.to, "");
    }
    return new Response(accepted);
  };
  return { fetch: fetchMock as typeof fetch, state, ranges, times };
}

let tokens = 0;
/** 每个 Token 单独限流，所以每个测试用自己的。 */
const newCredentials = () => ({ token: `token-${++tokens}`, queryId: "1099104" });

async function collect(days: Day[], since: string, before: string) {
  const { fetch, ranges, state } = createIbkr(days);
  const ctx = createContext(newCredentials(), fetch);
  const found: HistoryDay[] = [];
  const read = async () => {
    const range = { since, before: settledAt(before) };
    for await (const day of ibkr.history!.fetch(ctx, range)) found.push(day);
    return found;
  };
  return { read, found, ranges, state };
}

describe("逐日取回", () => {
  const start = () => vi.setSystemTime(new Date("2026-12-24T06:00:00Z"));

  test("从新到旧，每个交易日一份，到要求的日期为止", async () => {
    start();
    const { read } = await collect(
      simulate("2026-11-02", "2026-12-23"),
      "2026-12-15",
      "2026-12-23",
    );
    // 纽约收盘时，北京已经是第二天。
    expect((await read()).map(({ takenAt }) => toDay(takenAt))).toEqual([
      "2026-12-23",
      "2026-12-22",
      "2026-12-19",
      "2026-12-18",
      "2026-12-17",
      "2026-12-16",
      "2026-12-15",
    ]);
  });

  test("每笔出入金正好归到一天，最早那天的已经在持仓里", async () => {
    start();
    const days = simulate("2026-10-01", "2026-12-23");
    const { read } = await collect(days, "2026-10-02", "2026-12-23");
    const flows = (await read()).flatMap((day) => day.cashFlows.map((flow) => flow.externalId));
    const expected = days.slice(1).filter(({ deposit }) => !deposit.isZero());
    expect(expected.length).toBeGreaterThan(5);
    expect(flows.toSorted()).toEqual(expected.map(({ date }) => `U1:${date}`));
  });

  test("超过 365 天时分段，中间没有缺口", async () => {
    start();
    const days = simulate("2025-06-02", "2026-12-23");
    const { read, ranges } = await collect(days, "2025-06-03", "2026-12-23");
    expect(await read()).toHaveLength(days.length - 1);
    const spans = ranges.filter(({ from, to }) => from !== to);
    expect(spans.length).toBeGreaterThan(1);
    for (const { from, to } of spans) {
      expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBeLessThan(365);
    }
  });

  test("更早的分红分段取回，不重复也不遗漏", async () => {
    start();
    const days = simulate("2025-01-06", "2026-12-23");
    const { fetch, ranges } = createIbkr(days);
    const ctx = createContext(newCredentials(), fetch);
    const from = settledAt("2025-02-03");
    const items = (await ibkr.fetchIncomes!(ctx, { from, to: new Date() }))!;
    const expected = days
      .filter(({ date, dividend }) => date > "2025-02-03" && !dividend.isZero())
      .map(({ date }) => `U1:D${date}`);
    expect(expected.length).toBeGreaterThan(20);
    expect([...new Set(items.map(({ externalId }) => externalId))].toSorted()).toEqual(expected);
    expect(ranges).toHaveLength(1);
  });

  test("补到开户为止，还没有入金的日子不算", async () => {
    start();
    const zero = new Decimal(0);
    const empty = ["2026-12-14", "2026-12-15"].map((date) => ({
      date,
      cash: zero,
      shares: zero,
      price: new Decimal(1),
      deposit: zero,
      dividend: zero,
    }));
    const days = [...empty, ...simulate("2026-12-16", "2026-12-23")];
    const { read } = await collect(days, "2026-01-01", "2026-12-23");
    expect(toDay((await read()).at(-1)!.takenAt)).toBe("2026-12-17");
  });

  test("查出最早能补到哪天，正好补到那天为止", async () => {
    start();
    const days = simulate("2025-06-02", "2026-12-23");
    const ctx = createContext(newCredentials(), createIbkr(days).fetch);
    const earliest = await ibkr.history!.earliest(ctx, settledAt("2026-12-23"));
    // 纽约收盘时，北京已经是第二天。
    expect(earliest).toBe("2025-06-03");
    const { read } = await collect(days, earliest!, "2026-12-23");
    expect(toDay((await read()).at(-1)!.takenAt)).toBe(earliest);
  });

  test("开户以前没有报表时，以最早的净值为准；一开始就没有报表时报错", async () => {
    start();
    // 开户那天正好在第一段的开头，所以还要再往前查一段。
    const server = createIbkr(simulate("2025-12-24", "2026-12-23"));
    server.state.failWith = ({ from }) => (from < "2025-12-24" ? "1003" : undefined);
    const find = () =>
      ibkr.history!.earliest(
        createContext(newCredentials(), server.fetch),
        settledAt("2026-12-23"),
      );
    expect(await find()).toBe("2025-12-25");
    server.state.failWith = () => "1003";
    await expect(find()).rejects.toThrow("没有这段时间的报表");
  });

  test("平台没有按要求的日期返回时报错，不会把别的日子当成历史", async () => {
    start();
    const { read, found, state } = await collect(
      simulate("2026-11-02", "2026-12-23"),
      "2026-11-10",
      "2026-12-18",
    );
    state.ignoresDates = true;
    await expect(read()).rejects.toThrow("没有给出截至 2026-12-18 的报表");
    expect(found).toEqual([]);
  });
});

const FIRST = "2026-11-02";
const LAST = "2026-12-23";

/** 一个用模拟 IBKR 的库。at 是接入时的报表日期。 */
async function setup(days: Day[], at: string) {
  const db = await createTestDb();
  await db.insert(fxRates).values([
    { date: "2026-01-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-01-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const server = createIbkr(days);
  const deps: SyncDeps = {
    db,
    key: randomBytes(32),
    fetch: server.fetch,
    findProvider: getProvider,
  };
  const goTo = (date: string) => vi.setSystemTime(settledAt(date).getTime() + 3_600_000);
  goTo(at);
  const credentials = newCredentials();
  const id = await connectAccount(deps, ibkr, { name: "IBKR" }, credentials);
  const backfill = (signal?: AbortSignal) =>
    runBackfill({ ...deps, signal }, id, () => recomputeStale(deps));
  return { db, server, deps, id, credentials, goTo, backfill };
}

/** 每天每个资产一行，另外列出所有出入金。 */
async function readResults(db: SyncDeps["db"]) {
  const rows = await db.query.dailyValues.findMany();
  const flows = await db.select().from(cashFlows);
  const tidy = (value: string) => new Decimal(value).toDecimalPlaces(8).toString();
  return {
    days: rows
      .map(({ date, currency, instrumentId, value, netFlow, gain }) =>
        [date, currency, instrumentId === null, ...[value, netFlow, gain].map(tidy)].join(" "),
      )
      .toSorted(),
    flows: flows
      .map(({ date, source, externalId, amount }) =>
        [date, source, externalId, tidy(amount)].join(" "),
      )
      .toSorted(),
  };
}

const startOf = async (db: SyncDeps["db"]) =>
  toDay((await db.select().from(snapshots).orderBy(asc(snapshots.takenAt)).limit(1))[0]!.takenAt);

describe("补历史", () => {
  test("补出来的结果和从那天起每天同步完全一样", async () => {
    const days = simulate(FIRST, LAST);
    const daily = await setup(days, FIRST);
    for (const { date } of days.slice(1)) {
      daily.goTo(date);
      expect(await syncAccount(daily.deps, daily.id)).toBeUndefined();
    }
    await recomputeStale(daily.deps);

    const late = await setup(days, LAST);
    await recomputeStale(late.deps);
    await requestBackfill(late.db, late.id, addDays(FIRST, 1));
    await late.backfill();
    const [task] = await late.db.select().from(backfills);
    expect(task).toMatchObject({ lastError: null, finishedAt: expect.any(Date) });

    const [expected, actual] = [await readResults(daily.db), await readResults(late.db)];
    expect(expected.days.length).toBeGreaterThan(300);
    expect(actual).toEqual(expected);

    // 期初 + 净入金 + 收益 = 期末。
    const rows = await late.db.select().from(dailyValues).where(eq(dailyValues.currency, "USD"));
    const total = (field: "netFlow" | "gain") => Decimal.sum(...rows.map((row) => row[field]));
    const closing = days.at(-1)!;
    expect(total("netFlow").plus(total("gain")).toFixed(6)).toBe(
      closing.cash.plus(closing.shares.times(closing.price)).toFixed(6),
    );
  });

  test("中途停止后接着补，不重复也没有缺口", async () => {
    const days = simulate(FIRST, LAST);
    const whole = await setup(days, LAST);
    await requestBackfill(whole.db, whole.id, addDays(FIRST, 1));
    await whole.backfill();

    const { db, server, id, backfill } = await setup(days, LAST);
    await requestBackfill(db, id, addDays(FIRST, 1));
    const stopping = new AbortController();
    server.state.failWith = ({ from, to }) => {
      if (from === to && server.ranges.length > 27) stopping.abort();
      return undefined;
    };
    await backfill(stopping.signal);
    // 停止不算出错，已经取到的都保存了。
    expect((await db.select().from(backfills))[0]).toMatchObject({
      lastError: null,
      finishedAt: null,
    });
    const reached = await startOf(db);
    expect(reached > addDays(FIRST, 1)).toBe(true);
    const saved = await db.$count(snapshots);
    expect(saved).toBeGreaterThan(20);

    server.state.failWith = undefined;
    server.ranges.length = 0;
    await backfill();
    expect(server.ranges.every(({ to }) => to < reached)).toBe(true);
    expect(await readResults(db)).toEqual(await readResults(whole.db));
    expect(await db.$count(snapshots)).toBe(days.length);
  });

  test("出错时保存已经取到的，过一会儿再试；凭证失效时等重新连接", async () => {
    const { db, server, deps, id, credentials, backfill } = await setup(
      simulate(FIRST, LAST),
      LAST,
    );
    await requestBackfill(db, id, FIRST);
    expect(await dueBackfills(db)).toEqual([id]);
    server.state.failWith = ({ from, to }) =>
      from === to && to < "2026-12-18" ? "1003" : undefined;
    await backfill();
    expect(await startOf(db)).toBe("2026-12-19");
    const [task] = await db.select().from(backfills);
    expect(task!.lastError).toContain("没有这段时间的报表");
    expect(await dueBackfills(db)).toEqual([]);
    expect(await dueBackfills(db, new Date(Date.now() + 30 * 60_000))).toEqual([id]);
    expect((await db.select().from(accounts))[0]).toMatchObject({
      status: "active",
      lastError: null,
    });

    server.state.failWith = () => "1012";
    await backfill();
    expect((await db.select().from(accounts))[0]!.status).toBe("reauth_required");
    expect(await dueBackfills(db)).toEqual([]);
    server.state.failWith = undefined;
    await reconnectAccount(deps, id, credentials);
    expect(await dueBackfills(db)).toEqual([id]);
  });

  test("用户停止后不再保存，改日期后按新的补", async () => {
    const { db, server, id, backfill } = await setup(simulate(FIRST, LAST), LAST);
    await requestBackfill(db, id, FIRST);
    server.state.failWith = ({ from, to }) => {
      if (from === to && to === "2026-12-01") void stopBackfill(db, id);
      return undefined;
    };
    await backfill();
    expect(await db.select().from(backfills)).toEqual([]);
    const saved = await db.$count(snapshots);
    expect(saved).toBeLessThan(25);

    server.state.failWith = undefined;
    await requestBackfill(db, id, "2026-11-20");
    await backfill();
    expect(await startOf(db)).toBe("2026-11-20");
    await requestBackfill(db, id, "2026-11-10");
    expect(await dueBackfills(db)).toEqual([id]);
    await backfill();
    expect(await startOf(db)).toBe("2026-11-10");
  });

  test("已有的价格不够早时，马上重新取", async () => {
    const { db, id, backfill } = await setup(simulate(FIRST, LAST), LAST);
    const later = { pricesSince: "2026-12-10", nextPriceAt: new Date("2027-01-01T00:00:00Z") };
    await db.update(instruments).set(later);
    await requestBackfill(db, id, "2026-12-23");
    await backfill();
    // 12 月 23 日往前 14 天，已有的价格还差一天。
    expect(await db.select().from(instruments)).toMatchObject([
      { pricesSince: null, nextPriceAt: null },
      { pricesSince: null, nextPriceAt: null },
    ]);
  });

  test("服务停了几天时，能找出中间缺的日子，只重新取这几天", async () => {
    // 12 月 8 日休市，没有报表，也没有收盘价。
    const days = simulate(FIRST, LAST).filter(({ date }) => date !== "2026-12-08");
    const whole = await setup(days, "2026-12-01");
    const gapped = await setup(days, "2026-12-01");
    const online = days.filter(({ date }) => date > "2026-12-01");
    const offline = ["2026-12-04", "2026-12-07", "2026-12-09", "2026-12-16"];
    for (const { db, deps, id, goTo } of [whole, gapped]) {
      for (const { date } of online) {
        if (db === gapped.db && offline.includes(date)) continue;
        goTo(date);
        expect(await syncAccount(deps, id)).toBeUndefined();
      }
      const [stock] = await db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
      await db
        .insert(prices)
        .values(
          days.map(({ date, price }) => ({
            instrumentId: stock!.id,
            date: toDay(settledAt(date)),
            price: price.toString(),
            currency: "USD",
            source: "test",
            asOf: settledAt(date),
          })),
        )
        .onConflictDoNothing();
      await recomputeStale(deps);
    }
    const { db, server, id, backfill } = gapped;
    const missing = async () => (await findGaps(db, id, ibkr)).flatMap((gap) => gap.days);
    expect(await findGaps(whole.db, whole.id, ibkr)).toEqual([]);
    // 纽约收盘时，北京已经是第二天。
    expect(await missing()).toEqual(["2026-12-05", "2026-12-08", "2026-12-10", "2026-12-17"]);

    server.ranges.length = 0;
    await requestBackfill(db, id, await startOf(db));
    await backfill();
    const single = server.ranges.filter(({ from, to }) => from === to).map(({ to }) => to);
    expect(single).toEqual(offline.toReversed());
    expect(await missing()).toEqual([]);
    expect((await db.select().from(backfills))[0]!.finishedAt).not.toBeNull();
    await recomputeStale(gapped.deps);
    expect(await readResults(db)).toEqual(await readResults(whole.db));
  });

  test("往前补时顺便补上中间缺的，出错后重试不会漏掉", async () => {
    const { db, server, deps, id, goTo, backfill } = await setup(
      simulate(FIRST, LAST),
      "2026-12-14",
    );
    goTo(LAST);
    await syncAccount(deps, id);
    const [stock] = await db.select().from(instruments).where(eq(instruments.symbol, "AAPL"));
    const values = ["2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({
      instrumentId: stock!.id,
      date,
      price: "200",
      currency: "USD",
      source: "test",
      asOf: new Date(`${date}T00:00:00Z`),
    }));
    await db.insert(prices).values(values);
    const missing = async () => (await findGaps(db, id, ibkr)).flatMap((gap) => gap.days);
    expect(await missing()).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    server.state.failWith = ({ from, to }) =>
      from === to && to === "2026-12-16" ? "1003" : undefined;
    await requestBackfill(db, id, "2026-12-10");
    await backfill();
    // 出错之前取到的已经保存，剩下的下次再补。
    expect(await missing()).toEqual(["2026-12-16", "2026-12-17"]);
    expect(await startOf(db)).toBe("2026-12-15");
    server.state.failWith = undefined;
    await backfill();
    expect(await missing()).toEqual([]);
    expect(await startOf(db)).toBe("2026-12-10");
  });

  test("和日常更新共用额度，任何一分钟都不超过 10 次请求", async () => {
    const { db, server, deps, id, backfill } = await setup(simulate(FIRST, LAST), LAST);
    await requestBackfill(db, id, "2026-12-01");
    await Promise.all([backfill(), syncAccount(deps, id), syncAccount(deps, id)]);
    const { times } = server;
    expect(times.length).toBeGreaterThan(30);
    for (const [index, time] of times.entries()) {
      expect((times[index + 10] ?? Infinity) - time).toBeGreaterThan(60_000);
    }
  });

  test("页面代码和后台任务是两份模块时，也共用额度", async () => {
    const { server, credentials } = await setup(simulate(FIRST, LAST), LAST);
    server.times.length = 0;
    vi.resetModules();
    const copy = await import("./flex");
    expect(copy.downloadReport).not.toBe(downloadReport);
    const ctx = createContext(credentials, server.fetch);
    for (const download of [downloadReport, copy.downloadReport, downloadReport]) {
      await download(ctx);
    }
    expect(server.times).toHaveLength(6);
    const gaps = server.times.slice(1).map((time, index) => time - server.times[index]!);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(7_000);
  });

  test("只有一部分账户补了历史时，走势图标出从哪天起完整", async () => {
    const { db, deps, id, goTo, backfill } = await setup(simulate(FIRST, LAST), "2026-12-21");
    goTo(LAST);
    // 同样的报表，换成另一个账户的编号。
    const fetchOther: typeof fetch = async (...args) => {
      const reply = await deps.fetch(...args);
      return new Response((await reply.text()).replaceAll('"U1"', '"U2"'), reply);
    };
    const others = { ...deps, fetch: fetchOther };
    await connectAccount(others, ibkr, { name: "第二个" }, newCredentials());
    await recomputeStale(deps);
    const incompleteBefore = async () => {
      const overview = await getOverview(db, getProvider, { currency: "USD", range: "all" });
      return overview.state === "ready" ? overview.performance.incompleteBefore : "没有数据";
    };
    // 没有补过历史时，先后接入是正常情况，不标。
    expect(await incompleteBefore()).toBeNull();
    await requestBackfill(db, id, "2026-12-10");
    await backfill();
    expect(await incompleteBefore()).toBe("2026-12-24");
  });
});
