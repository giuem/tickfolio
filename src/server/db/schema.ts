import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { DailyQuota } from "../providers/types";

const id = () => bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity();
const ref = () => bigint({ mode: "number" });
const moment = () => timestamp({ withTimezone: true, mode: "date" });
/** 日期统一用 YYYY-MM-DD 字符串，按北京时间分界。 */
const day = () => date({ mode: "string" });

export const accountStatus = pgEnum("account_status", ["active", "reauth_required", "disabled"]);
export const syncSchedule = pgEnum("sync_schedule", ["default", "hourly", "daily", "manual"]);
/**
 * other 是没有行情源的其他资产，例如手动录入时自定义的，以及债券。
 * index 是用来比较收益率的指数，不会出现在持仓里。
 */
export const instrumentKind = pgEnum("instrument_kind", [
  "stock",
  "fund",
  "crypto",
  "cash",
  "option",
  "other",
  "index",
]);
export const snapshotSource = pgEnum("snapshot_source", ["sync", "manual", "backfill"]);
export const cashFlowSource = pgEnum("cash_flow_source", ["platform", "inferred", "initial"]);
/** transfer 是投入或取出的钱，income 是收益，existing 是本来就有的资产，不算投入也不算收益。 */
export const cashFlowCategory = pgEnum("cash_flow_category", ["transfer", "income", "existing"]);
/** 平台记录的收支。tax 是分红和利息的预扣税。 */
export const incomeKind = pgEnum("income_kind", ["dividend", "tax", "interest", "fee"]);
/** 后台任务的种类：账户同步、补历史、更新价格、更新汇率、重算每日数据。 */
export const jobKind = pgEnum("job_kind", ["sync", "backfill", "prices", "rates", "recompute"]);
/** partial 是一部分成功。interrupted 是应用停止时还没有做完。 */
export const jobOutcome = pgEnum("job_outcome", ["success", "partial", "failure", "interrupted"]);
export const displayCurrency = pgEnum("display_currency", ["USD", "CNY", "HKD"]);

/** 一个已连接的平台。 */
export const accounts = pgTable("accounts", {
  id: id(),
  providerId: text().notNull(),
  name: text().notNull(),
  /** AES-256-GCM 密文。手动录入没有凭证。 */
  credentials: text(),
  /** 平台上的账户编号，例如 UID、钱包地址。用来认出重复添加的账户，更新后才有。 */
  platformIds: jsonb().$type<string[]>().notNull().default([]),
  schedule: syncSchedule().notNull().default("default"),
  /** 自动识别的出入金算不算投入。不算时当作已有资产，投入由用户自己录。手动录入的账户用不到。 */
  recordCashFlows: boolean().notNull().default(true),
  status: accountStatus().notNull().default("active"),
  /** 下一次自动更新的时间。为空表示只手动更新，或等待重新连接。 */
  nextSyncAt: moment(),
  /** 在此之前不再请求平台，手动更新也一样。 */
  blockedUntil: moment(),
  /** 连续失败次数，用来计算退避时间。 */
  failureCount: integer().notNull().default(0),
  lastSuccessAt: moment(),
  lastError: text(),
  lastErrorAt: moment(),
  /** 到这天为止的每日数据已经算好。有新数据时往前移，后台会接着往后算。 */
  computedThrough: day(),
  /** 从这一刻起的分红、利息和费用都已经取回。补了更早的历史、或者平台给不全时，下次更新重新取。 */
  incomesSince: moment(),
  /** 平台自己给出的总资产，用来核对有没有漏掉子账户。 */
  reportedTotal: numeric(),
  reportedCurrency: text(),
  /** 不影响同步的提醒，例如 key 带有交易权限。每次同步成功后整体替换。 */
  warnings: jsonb().$type<string[]>().notNull().default([]),
  /** 最近一次更新时 API key 剩余的额度。平台不提供时为空。 */
  quota: jsonb().$type<DailyQuota>(),
  createdAt: moment().notNull().defaultNow(),
});

/** 补接入以前的历史。补到了哪天看最早的快照，所以中断后可以接着补。 */
export const backfills = pgTable("backfills", {
  accountId: ref()
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  /** 用户要求从哪天开始。 */
  since: day().notNull(),
  /** 在此之前不自动重试。 */
  retryAt: moment(),
  /** 平台限流，在此之前不再请求，手动重试也一样。 */
  blockedUntil: moment(),
  lastError: text(),
  /** 已经补到 since，或者平台没有更早的记录。 */
  finishedAt: moment(),
});

/** 后台任务的运行记录，只用来查看。没有事情可做的那几轮不记。 */
export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    kind: jobKind().notNull(),
    /** 只针对一个账户的任务才有。 */
    accountId: ref().references(() => accounts.id, { onDelete: "cascade" }),
    startedAt: moment().notNull(),
    /** 为空表示正在运行。 */
    finishedAt: moment(),
    outcome: jobOutcome(),
    /** 成功了多少，单位由种类决定：资产、账户、天数。 */
    done: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    error: text(),
  },
  (t) => [
    index("job_runs_kind").on(t.kind, t.id),
    check("job_runs_has_outcome", sql`(${t.finishedAt} is null) = (${t.outcome} is null)`),
  ],
);

/** 已经跳转到平台、还没有返回的授权。 */
export const oauthRequests = pgTable(
  "oauth_requests",
  {
    /** state 的 SHA-256。 */
    stateHash: text().primaryKey(),
    providerId: text().notNull(),
    /** 要重新授权的账户。为空表示新建，这时 name、schedule 和 recordCashFlows 是新账户的设置。 */
    accountId: ref().references(() => accounts.id, { onDelete: "cascade" }),
    name: text(),
    schedule: syncSchedule().notNull().default("default"),
    recordCashFlows: boolean().notNull().default(true),
    redirectUri: text().notNull(),
    /** AES-256-GCM 密文，包含换取令牌要用的 PKCE verifier。 */
    pending: text().notNull(),
    expiresAt: moment().notNull(),
  },
  (t) => [
    check("oauth_requests_has_target", sql`(${t.accountId} is null) = (${t.name} is not null)`),
  ],
);

export const instruments = pgTable(
  "instruments",
  {
    id: id(),
    kind: instrumentKind().notNull(),
    symbol: text().notNull(),
    name: text().notNull(),
    /** 股票是市场（US、HK、CN），链上代币是链名，其余为空字符串。 */
    market: text().notNull().default(""),
    contractAddress: text(),
    /** 计价货币。 */
    currency: text().notNull(),
    /** 下一次取价格的时间，为空表示马上取。 */
    nextPriceAt: moment(),
    /** 已经向行情源要过从这天开始的历史价格。 */
    pricesSince: day(),
    /** 最近一次没有取到价格的原因，取到后清空。 */
    priceError: text(),
    /** 从什么时候开始一直取不到价格。 */
    priceFailedSince: moment(),
  },
  (t) => [
    unique("instruments_identity")
      .on(t.kind, t.market, t.symbol, t.contractAddress)
      .nullsNotDistinct(),
  ],
);

/** 某账户某时刻的完整持仓。只追加，同一时刻以 id 较大的为准。 */
export const snapshots = pgTable(
  "snapshots",
  {
    id: id(),
    accountId: ref()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    takenAt: moment().notNull(),
    source: snapshotSource().notNull(),
    createdAt: moment().notNull().defaultNow(),
  },
  (t) => [index("snapshots_account_taken_at").on(t.accountId, t.takenAt, t.id)],
);

export const positions = pgTable(
  "positions",
  {
    id: id(),
    snapshotId: ref()
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    instrumentId: ref()
      .notNull()
      .references(() => instruments.id),
    /** 负债为负。只知道金额的资产为空。 */
    quantity: numeric(),
    amount: numeric(),
    amountCurrency: text(),
    /** 平台给出的每一份的成本，用资产的计价货币。平台没有给出时为空。 */
    unitCost: numeric(),
    /** DeFi 仓位分组，普通持仓为空。 */
    groupKey: text(),
    groupName: text(),
  },
  (t) => [
    // 同一个 DeFi 仓位里，同一代币可以既有存款又有借款，各占一行。
    uniqueIndex("positions_identity").on(
      t.snapshotId,
      t.instrumentId,
      sql`coalesce(${t.groupKey}, '')`,
      sql`coalesce(${t.quantity} < 0, false)`,
    ),
    index("positions_instrument").on(t.instrumentId),
    // 查 DeFi 仓位最近的名称。
    index("positions_group")
      .on(t.groupKey, t.id)
      .where(sql`${t.groupKey} is not null`),
    check("positions_has_value", sql`${t.quantity} is not null or ${t.amount} is not null`),
    check(
      "positions_amount_has_currency",
      sql`(${t.amount} is null) = (${t.amountCurrency} is null)`,
    ),
  ],
);

/** 每个资产每天一条收盘价，另有最多一条最新价。 */
export const prices = pgTable(
  "prices",
  {
    id: id(),
    instrumentId: ref()
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    date: day().notNull(),
    price: numeric().notNull(),
    currency: text().notNull(),
    source: text().notNull(),
    isLatest: boolean().notNull().default(false),
    /** 价格对应的时刻，用来标明沿用的是哪天的价格。 */
    asOf: moment().notNull(),
  },
  (t) => [
    uniqueIndex("prices_close")
      .on(t.instrumentId, t.date)
      .where(sql`not ${t.isLatest}`),
    uniqueIndex("prices_latest")
      .on(t.instrumentId)
      .where(sql`${t.isLatest}`),
    check("prices_not_negative", sql`${t.price} >= 0`),
  ],
);

/** 拆股和合股。价格都存原始价，由这里的比例换算持仓数量。 */
export const splits = pgTable(
  "splits",
  {
    instrumentId: ref()
      .notNull()
      .references(() => instruments.id, { onDelete: "cascade" }),
    /** 生效时刻，也就是当天开盘。 */
    effectiveAt: moment().notNull(),
    /** 1 股变成多少股。 */
    ratio: numeric().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.instrumentId, t.effectiveAt] }),
    check("splits_positive", sql`${t.ratio} > 0`),
  ],
);

/** USDT 也当作货币，因为交易所的价格以它计价，而它并不总等于 1 美元。 */
export const fxRates = pgTable(
  "fx_rates",
  {
    date: day().notNull(),
    currency: text().notNull(),
    /** 1 美元可以换多少该货币。 */
    perUsd: numeric().notNull(),
    source: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.date, t.currency] }),
    check("fx_rates_positive", sql`${t.perUsd} > 0`),
  ],
);

export const cashFlows = pgTable(
  "cash_flows",
  {
    id: id(),
    accountId: ref()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: day().notNull(),
    /** 平台记录的发生时刻。用来判断哪一份快照已经包含这笔钱。 */
    occurredAt: moment(),
    /** 流入为正。单位是 instrument 的数量，法币就是金额，充值 BTC 就是币数。 */
    amount: numeric().notNull(),
    instrumentId: ref()
      .notNull()
      .references(() => instruments.id),
    source: cashFlowSource().notNull(),
    category: cashFlowCategory().notNull().default("transfer"),
    /** 归类由用户改过，重算时保留。 */
    corrected: boolean().notNull().default(false),
    /** 平台流水号。自动识别的没有。 */
    externalId: text(),
  },
  (t) => [
    unique("cash_flows_external_id").on(t.accountId, t.externalId),
    uniqueIndex("cash_flows_derived")
      .on(t.accountId, t.date)
      .where(sql`${t.source} <> 'platform'`),
    index("cash_flows_account_date").on(t.accountId, t.date),
    check(
      "cash_flows_platform_has_external_id",
      sql`(${t.source} = 'platform') = (${t.externalId} is not null and ${t.occurredAt} is not null)`,
    ),
  ],
);

/** 平台记录的分红、利息、税和手续费。只用来说明收益的来源，不影响每日数据。 */
export const incomes = pgTable(
  "incomes",
  {
    id: id(),
    accountId: ref()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: day().notNull(),
    kind: incomeKind().notNull(),
    /** 收入为正，支出为负。 */
    amount: numeric().notNull(),
    currency: text().notNull(),
    /** 分红来自哪个资产。平台没有说明，或者从来没有持有过时为空。 */
    instrumentId: ref().references(() => instruments.id, { onDelete: "set null" }),
    externalId: text().notNull(),
  },
  (t) => [
    unique("incomes_external_id").on(t.accountId, t.externalId),
    index("incomes_date").on(t.date),
  ],
);

/**
 * 由其他表算出，可以随时重建。
 *
 * 每个资产一行，在几个 DeFi 仓位里的分别计算。净流入是数量变化乘当日价格，所以包含账户内部的买卖。
 * instrument 为空的一行是账户层面的差额：内部买卖在这里抵消，分红、利息和手续费在这里计入收益。
 * 因此任意一组行相加都满足：期初 + 净入金 + 收益 = 期末。
 */
export const dailyValues = pgTable(
  "daily_values",
  {
    id: id(),
    accountId: ref()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    instrumentId: ref().references(() => instruments.id, { onDelete: "cascade" }),
    /** 所在的 DeFi 仓位，普通持仓为空。 */
    groupKey: text(),
    date: day().notNull(),
    currency: displayCurrency().notNull(),
    value: numeric().notNull(),
    netFlow: numeric().notNull(),
    gain: numeric().notNull(),
    /** 净流入里属于已有资产的部分，例如接入时的持仓。只记在 instrument 为空的那一行。 */
    existing: numeric().notNull().default("0"),
  },
  (t) => [
    unique("daily_values_identity")
      .on(t.accountId, t.instrumentId, t.groupKey, t.date, t.currency)
      .nullsNotDistinct(),
    // account_id 在中间，每个账户的第一天和最后一天可以直接从索引两端取。只按日期查时，Postgres 会逐个账户跳着扫描。
    index("daily_values_currency_account_date").on(t.currency, t.accountId, t.date),
  ],
);

/** 用户给账户分的组，例如“加密货币”。一个账户可以有几个标签。名称里用 / 分级，见 tag-tree.ts。 */
export const tags = pgTable(
  "tags",
  {
    id: id(),
    name: text().notNull().unique(),
    /** tokens.css 里 --series-1 到 --series-7 的序号，或者自定义的 #rrggbb。为空表示跟随上级。 */
    color: text(),
    /** tag-icons.ts 里的名称，或者表示圆点的 dot。为空表示跟随上级，没有上级时是圆点。 */
    icon: text(),
    description: text().notNull().default(""),
  },
  (t) => [check("tags_color_is_valid", sql`${t.color} ~ '^([1-7]|#[0-9a-f]{6})$'`)],
);

export const accountTags = pgTable(
  "account_tags",
  {
    accountId: ref()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    tagId: ref()
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.tagId] }), index("account_tags_tag").on(t.tagId)],
);

/** 用户录入的投入，可以算在一个标签或者一个账户上。都不填时只计入总数。 */
export const contributions = pgTable(
  "contributions",
  {
    id: id(),
    date: day().notNull(),
    /** 取出为负。 */
    amount: numeric().notNull(),
    currency: text().notNull(),
    accountId: ref().references(() => accounts.id, { onDelete: "cascade" }),
    /** 标签下还有投入时不能删除标签。 */
    tagId: ref().references(() => tags.id),
    /** 是接入以前投的钱。有了它，接入时已有的资产就不再当作收益的起点。 */
    coversPast: boolean().notNull().default(true),
    note: text().notNull().default(""),
    createdAt: moment().notNull().defaultNow(),
  },
  (t) => [
    check("contributions_has_one_target", sql`${t.accountId} is null or ${t.tagId} is null`),
    index("contributions_account").on(t.accountId),
    index("contributions_tag").on(t.tagId),
  ],
);

/** 只有一个用户，所以最多一行。 */
export const owner = pgTable(
  "owner",
  {
    id: smallint().primaryKey().default(1),
    passwordHash: text().notNull(),
  },
  (t) => [check("owner_single_row", sql`${t.id} = 1`)],
);

export const sessions = pgTable("sessions", {
  /** Cookie 里令牌的 SHA-256。数据库泄露时不能直接拿来登录。 */
  tokenHash: text().primaryKey(),
  expiresAt: moment().notNull(),
});

/** 给 AI 助手的 key，只能用来访问 MCP 接口。 */
export const agentKeys = pgTable("agent_keys", {
  id: id(),
  /** 用户起的名称，用来分清给了谁。 */
  name: text().notNull(),
  /** key 的 SHA-256。原文只在新建时显示一次。 */
  tokenHash: text().notNull().unique("agent_keys_token_hash"),
  createdAt: moment().notNull().defaultNow(),
  /** 最近一次使用，最多一分钟记一次。从来没有用过时为空。 */
  lastUsedAt: moment(),
});

/** 登录用的 passkey。这里只有公钥，私钥在用户的设备上。 */
export const passkeys = pgTable("passkeys", {
  id: id(),
  /** 用户起的名称，用来分清是哪台设备。 */
  name: text().notNull(),
  /** 添加时浏览器打开的地址，例如 https://portfolio.example.com。只能在这个地址登录。 */
  origin: text().notNull(),
  /** 设备给出的编号，base64url。 */
  credentialId: text().notNull().unique("passkeys_credential_id"),
  /** COSE 格式的公钥，base64url。 */
  publicKey: text().notNull(),
  /** 设备报告的使用次数，变小说明私钥可能被复制过。很多设备始终是 0。 */
  counter: bigint({ mode: "number" }).notNull(),
  createdAt: moment().notNull().defaultNow(),
  lastUsedAt: moment(),
});
