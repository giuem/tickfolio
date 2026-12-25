import { expect, test } from "vite-plus/test";
import { addDays } from "../calendar";
import { moneyWeighted } from "./money-weighted";

const at = (day: number, value: string, principal: string) => ({
  date: addDays("2025-01-01", day),
  value,
  principal,
});

test("没有出入金时，收益率就是涨幅，满一年时年化和它相同", () => {
  const { rate, annualRate } = moneyWeighted([at(0, "1000", "1000"), at(365, "1100", "1000")]);
  expect(rate).toBe("0.1");
  expect(Number(annualRate)).toBeCloseTo(0.1, 5);
});

test("钱少时赚、钱多时亏，收益率按平均投入的本金算", () => {
  // 1000 涨到 2000，再投入 8000，然后跌 10%：TWR 是 +80%，实际没有赚钱。
  const points = [at(0, "1000", "1000"), at(365, "10000", "9000"), at(730, "9000", "9000")];
  expect(moneyWeighted(points)).toEqual({ rate: "0", annualRate: "0" });
  const { rate, annualRate } = moneyWeighted([...points.slice(0, 2), at(730, "9500", "9000")]);
  expect(rate).toBe("0.1");
  // 1000 投了两年，8000 投了一年。
  const annual = 1 + Number(annualRate);
  expect(1000 * annual ** 2 + 8000 * annual).toBeCloseTo(9500, 0);
});

test("不到 90 天不算年化", () => {
  const { rate, annualRate } = moneyWeighted([at(0, "1000", "1000"), at(89, "1100", "1000")]);
  expect({ rate, annualRate }).toEqual({ rate: "0.1", annualRate: null });
  expect(moneyWeighted([at(0, "1000", "1000"), at(90, "1100", "1000")]).annualRate).not.toBeNull();
});

test("算不出来时返回空", () => {
  const empty = { rate: null, annualRate: null };
  expect(moneyWeighted([])).toEqual(empty);
  expect(moneyWeighted([at(0, "1000", "1000")])).toEqual(empty);
  // 取出的比投入的多。
  expect(moneyWeighted([at(0, "100", "100"), at(1, "50", "-900"), at(200, "60", "-900")])).toEqual(
    empty,
  );
});
