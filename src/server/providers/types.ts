import type { z } from "zod";
import type { Decimal } from "../decimal";
import type { incomeKind, instruments } from "../db/schema";

type InstrumentRow = typeof instruments.$inferInsert;

/** 用来找到或新建资产的信息。 */
export type InstrumentRef = Pick<InstrumentRow, "kind" | "symbol" | "name" | "currency"> &
  Partial<Pick<InstrumentRow, "market" | "contractAddress">>;

export type ProviderPosition = {
  instrument: InstrumentRef;
  group?: { key: string; name: string };
} & (
  | {
      /** 负债为负。期权已经乘过合约乘数。 */
      quantity: Decimal;
      /** 平台给出的单价，用资产的计价货币。没有行情源的资产靠它估值。 */
      price?: Decimal;
      /** 平台给出的每一份的成本，用资产的计价货币。怎么算由平台决定，例如平均成本或摊薄成本。 */
      unitCost?: Decimal;
    }
  | { amount: Decimal; amountCurrency: string }
);

/** API key 当天的请求额度，来自最近一次响应。 */
export interface DailyQuota {
  /** 由 key 算出的编号，用来认出共用同一个 key 的账户。不能是 key 本身。 */
  keyId: string;
  limit: number;
  remaining: number;
  /** ISO 时间。 */
  resetsAt: string;
  readAt: string;
}

export interface PositionSnapshot {
  positions: ProviderPosition[];
  /** 平台上的账户编号，换了 key 也不变。一份凭证可以对应几个账户，例如 IBKR。取不到时为空。 */
  accountIds?: string[];
  /** 持仓对应的时刻，默认是取数的时刻。来自日终报表时填报表的时刻，出入金也要用同样的算法。 */
  takenAt?: Date;
  /** 平台自己给出的总资产。和我们算出的相差超过 1% 时提醒，用来发现漏掉的子账户。 */
  reportedTotal?: { amount: Decimal; currency: string };
  /** 不影响同步、但用户应该知道的事，例如 key 带有提币权限。 */
  warnings?: string[];
  quota?: DailyQuota;
}

export interface ProviderCashFlow {
  /** 平台流水号，同一账户内唯一。 */
  externalId: string;
  occurredAt: Date;
  instrument: InstrumentRef;
  /** 流入为正，单位是资产数量。 */
  amount: Decimal;
}

/** 分红、利息、税或手续费。 */
export interface ProviderIncome {
  /** 平台流水号，同一账户内唯一。 */
  externalId: string;
  occurredAt: Date;
  kind: (typeof incomeKind.enumValues)[number];
  /** 收入为正，支出为负。 */
  amount: Decimal;
  currency: string;
  /** 分红来自哪个资产。 */
  instrument?: Pick<InstrumentRef, "kind" | "market" | "symbol">;
}

export interface DateRange {
  /** 不包含这一刻：它可能正好是第一份快照的时刻，之前的出入金已经在快照里。 */
  from: Date;
  to: Date;
}

/** 接入以前某一天结束时的完整持仓。 */
export interface HistoryDay {
  takenAt: Date;
  positions: ProviderPosition[];
  /** 这一刻之后，到后一份快照为止发生的出入金，包含后一份快照的那一刻。 */
  cashFlows: ProviderCashFlow[];
}

/** 一次更新从头到尾用同一个对象，可以用它作为键，让几个方法共用一次请求的结果。 */
export interface Context<C> {
  credentials: C;
  fetch: typeof fetch;
  signal: AbortSignal;
  now: Date;
}

export interface Field {
  name: string;
  label: string;
  /** 不回显的输入框。 */
  secret?: boolean;
  placeholder?: string;
  /** 可以一次添加几个账户、每个账户各填一个的内容（例如钱包地址），值是一个的格式，不分大小写。 */
  itemPattern?: string;
  /** 可以不填。 */
  optional?: boolean;
}

export type Auth<C> =
  | {
      type: "oauth";
      /** 返回要跳转到的授权地址，以及换取令牌时需要的临时数据。 */
      authorize(request: { redirectUri: string; state: string; fetch: typeof fetch }): Promise<{
        url: string;
        pending: Record<string, string>;
      }>;
      exchange(callback: {
        code: string;
        redirectUri: string;
        pending: Record<string, string>;
        fetch: typeof fetch;
      }): Promise<C>;
      needsRefresh(credentials: C, now: Date): boolean;
      refresh(credentials: C, options: { fetch: typeof fetch }): Promise<C>;
      schema: z.ZodType<C>;
    }
  | { type: "fields"; schema: z.ZodType<C>; fields: Field[] }
  | { type: "none" };

export interface PositionProvider<C = unknown> {
  id: string;
  name: string;
  auth: Auth<C>;
  /** 连接页上的说明，例如需要勾选哪些权限。 */
  help?: string;
  /** 显示在剩余额度后面的说明。 */
  quotaNote?: string;
  /** 单位是分钟。every 是默认更新频率，minInterval 是两次更新的最短间隔。 */
  schedule: { every: number; minInterval: number };
  /** 要么返回完整持仓，要么抛错。任何一个子账户失败都要抛错，否则资产会凭空减少。 */
  fetchPositions(ctx: Context<C>): Promise<PositionSnapshot>;
  fetchCashFlows?(ctx: Context<C>, range: DateRange): Promise<ProviderCashFlow[]>;
  /**
   * 分红、利息、税和手续费。from 可以早到第一份快照，所以时间可能很长。
   * 平台现在给不全时返回 undefined，例如没有勾选需要的内容，以后会重新取全部。
   */
  fetchIncomes?(ctx: Context<C>, range: DateRange): Promise<ProviderIncome[] | undefined>;
  /** 平台能给出过去每天的完整持仓时才实现。 */
  history?: {
    /** 显示在设置里，例如大约要多久。 */
    note: string;
    /** 只在这个市场开市的日子才有数据。不填表示每个工作日都有。 */
    market?: string;
    /** 最早能补到哪天（北京时间的日期）。before 之前什么都没有时返回 undefined。 */
    earliest(ctx: Context<C>, before: Date): Promise<string | undefined>;
    /**
     * 从 before 的前一天开始，从新到旧逐日给出，中间不能缺少任何一天。
     * 到 since（北京时间的日期）为止，或者平台没有更早的记录时结束。
     */
    fetch(ctx: Context<C>, range: { since: string; before: Date }): AsyncIterable<HistoryDay>;
  };
}
