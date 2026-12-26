import { z } from "zod";
import { listAccounts } from "../accounts/manage";
import { listManualHoldings } from "../accounts/manual";
import { findAccount } from "../accounts/sync";
import type { Transaction } from "../accounts/snapshots";
import type { Decimal } from "../decimal";
import { RefusedError } from "../input";
import { sampleDays } from "../portfolio/allocation";
import { DISPLAY_CURRENCIES } from "../portfolio/calculate";
import { getCashFlows } from "../portfolio/cash-flows";
import { loadTargets } from "../portfolio/contributions";
import { getHoldings } from "../portfolio/holdings";
import { getIncomeReport } from "../portfolio/incomes";
import { getInstrument } from "../portfolio/instrument";
import { getOverview } from "../portfolio/overview";
import { RANGES } from "../portfolio/ranges";
import { readConsistently } from "../portfolio/read";
import { type FilterOptions, resolveFilter, type Scope } from "../portfolio/scope";
import { listTags } from "../portfolio/tags";
import { searchInstruments } from "../prices/search";
import { manual } from "../providers/manual";
import type { FilterSearch } from "../../ui/account-filter";
import { defineTool, type ToolDeps } from "./tool";

const id = z.number().int().positive();
const currency = z.enum(DISPLAY_CURRENCIES).default("USD").describe("金额换算成哪种货币。");
const range = z.enum(RANGES).describe("看多长时间。ytd 是今年以来，all 是有数据以来。");
const filter = {
  tagIds: z.array(id).optional().describe("只看加了这些标签或它们下级的账户。"),
  accountIds: z.array(id).optional().describe("只看这些账户。和 tagIds 一起用时，看两者合起来的。"),
};
interface Filter {
  tagIds?: number[];
  accountIds?: number[];
}

const toSearch = ({ tagIds, accountIds }: Filter): FilterSearch => ({
  tag: tagIds?.join() || undefined,
  account: accountIds?.join() || undefined,
});

/** 页面会忽略已经删除的 id，这里要报错，否则助手会把全部账户当成它要看的那一个。 */
function assertKnown({ tags, accounts }: FilterOptions, { tagIds = [], accountIds = [] }: Filter) {
  const missing = (ids: number[], known: { id: number }[]) =>
    ids.filter((id) => !known.some((item) => item.id === id));
  const problems = [
    { name: "标签", ids: missing(tagIds, tags) },
    { name: "账户", ids: missing(accountIds, accounts) },
  ].filter(({ ids }) => ids.length > 0);
  if (problems.length === 0) return;
  throw new RefusedError(
    problems.map(({ name, ids }) => `没有这个${name}：${ids.join("、")}。`).join(""),
  );
}

const readInScope = <T>(
  { db }: ToolDeps,
  requested: Filter,
  read: (tx: Transaction, scope: Scope) => Promise<T>,
) =>
  readConsistently(db, async (tx) => {
    const { filter, scope } = await resolveFilter(tx, toSearch(requested));
    assertKnown(filter, requested);
    return read(tx, scope);
  });

/** 走势只给出大约这么多个点，够看出变化，又不会占满助手的上下文。 */
const HISTORY_POINTS = 60;

function sample<T extends { date: string }>(points: readonly T[]) {
  const dates = points.map(({ date }) => date);
  const kept = new Set(sampleDays(dates, HISTORY_POINTS));
  return points.filter(({ date }) => kept.has(date));
}

/** 和页面一样最多保留 8 位小数。 */
const formatQuantity = (quantity: Decimal | null) =>
  quantity && quantity.toDecimalPlaces(8).toString();

/** 数量变化最多列出这么多条，新的在前。 */
const MAX_CHANGES = 50;

export const readTools = [
  defineTool({
    name: "list_accounts",
    title: "列出账户和标签",
    description:
      "所有账户现在的金额、更新状态和提醒，以及所有标签。其他工具要用的账户 id、标签 id 和标签名称都从这里取。cashFlowsSince 是从哪天起自动识别充值和提现，没有的话不会自动识别。",
    effect: "read",
    input: z.object({ currency }),
    async run(deps, { currency }) {
      const syncing = await deps.jobs.syncingAccounts();
      const rows = await listAccounts(deps, currency);
      const tags = await listTags(deps.db);
      const targets = await loadTargets(deps.db, deps.findProvider);
      const sinceOf = (list: typeof targets.accounts, id: number) =>
        list.find((target) => target.id === id)?.since;
      return {
        currency,
        accounts: rows.map((account) => ({
          id: account.id,
          name: account.name,
          platform: account.provider.name,
          platformIds: account.platformIds,
          /** 手动录入的，可以用 save_manual_holding 修改持仓。 */
          isManual: account.provider.auth.type === "none",
          tags: tags.flatMap(({ name, accountIds }) =>
            accountIds.includes(account.id) ? [name] : [],
          ),
          value: account.value,
          status: account.status,
          syncing: syncing.has(account.id),
          /** 有新数据还没有算进金额。 */
          settling: account.settling,
          schedule: account.schedule,
          recordCashFlows: account.recordCashFlows,
          cashFlowsSince: sinceOf(targets.accounts, account.id),
          lastSuccessAt: account.lastSuccessAt?.toISOString(),
          lastError: account.lastError ?? undefined,
          warnings: account.warnings,
          historySince: account.history.since,
        })),
        tags: tags.map(({ id, name, description, own, scope }) => ({
          id,
          name,
          description,
          ...own,
          /** 包括下级标签里的账户。 */
          accountIds: scope,
          cashFlowsSince: sinceOf(targets.tags, id),
        })),
        cashFlowsSince: targets.since,
      };
    },
  }),
  defineTool({
    name: "get_overview",
    title: "看总览",
    description:
      "总资产、今日涨跌、累计收益和投入，一段时间的收益率、回撤、每月收益和收益来源，以及按类别、账户、币种和资产的分布。performance.rate 是时间加权收益率，不受出入金影响，可以和 benchmarks 比较。moneyWeighted 按实际投入的钱算。",
    effect: "read",
    input: z.object({ currency, range: range.default("ytd"), ...filter }),
    async run({ db, findProvider }, { currency, range, ...requested }) {
      const query = { currency, range, ...toSearch(requested) };
      const overview = await getOverview(db, findProvider, query);
      assertKnown(overview.filter, requested);
      if (overview.state === "empty") return { state: "empty", connected: overview.connected };
      const { points, benchmarks, ...performance } = overview.performance;
      const { tags, ...invested } = overview.invested;
      return {
        currency,
        behind: overview.behind,
        total: overview.total,
        invested: {
          ...invested,
          tags: tags.map(
            ({ label: _label, color: _color, icon: _icon, depth: _depth, ...tag }) => tag,
          ),
        },
        performance: {
          range,
          from: points[0]!.date,
          through: points.at(-1)!.date,
          ...performance,
          benchmarks: benchmarks.map(({ symbol, name, rates }) => ({
            symbol,
            name,
            rate: rates.at(-1),
          })),
          history: sample(points).map(({ date, value, principal, rate }) => ({
            date,
            value,
            principal,
            rate,
          })),
        },
        monthly: overview.monthly,
        groups: overview.groups,
        movers: overview.movers,
        attribution: overview.attribution,
        freshness: overview.freshness,
      };
    },
  }),
  defineTool({
    name: "list_holdings",
    title: "列出持仓",
    description:
      "每个账户现在持有的每个资产，按金额从高到低。gain 是从 since 起的累计收益，unrealized 是按平台给出的成本算的盈亏。同一个资产在几个账户里各占一行，DeFi 仓位的代币写在 legs 里。leftover 是不属于现有持仓的收益。",
    effect: "read",
    input: z.object({
      currency,
      ...filter,
      includeDust: z
        .boolean()
        .default(false)
        .describe("是否列出不到 1 美元的资产。不列出时，hiddenDust 是它们的数量和合计。"),
    }),
    async run(deps, { currency, includeDust, ...requested }) {
      const holdings = await readInScope(deps, requested, (tx, scope) =>
        getHoldings(tx, currency, scope),
      );
      return {
        currency,
        since: holdings.since,
        through: holdings.through,
        total: holdings.total,
        assets: holdings.assets
          .filter(({ isDust }) => includeDust || !isDust)
          .map(({ key: _key, account, isDust: _isDust, quantity, legs, ...asset }) => ({
            ...asset,
            accountId: Number(account),
            quantity: formatQuantity(quantity),
            legs:
              legs.length > 0
                ? legs.map((leg) => ({ ...leg, quantity: formatQuantity(leg.quantity) }))
                : undefined,
          })),
        hiddenDust: includeDust ? undefined : holdings.dust.assets,
        leftover: holdings.leftover,
      };
    },
  }),
  defineTool({
    name: "get_instrument",
    title: "看一个资产",
    description:
      "一个资产在各个账户里的持仓、成本、分红，以及价格、金额和数量的变化。instrumentId 来自 list_holdings。",
    effect: "read",
    input: z.object({ instrumentId: id, currency, range: range.default("1y"), ...filter }),
    async run(deps, { instrumentId, currency, range, ...requested }) {
      const detail = await readInScope(deps, requested, (tx, scope) =>
        getInstrument(tx, currency, { id: instrumentId, range }, scope),
      );
      if (!detail) throw new RefusedError(`这些账户没有持有过这个资产：${instrumentId}`);
      const { places, prices, values, changes, quantity, ...instrument } = detail;
      return {
        currency,
        ...instrument,
        quantity: formatQuantity(quantity),
        places: places.map(({ key: _key, quantity, ...place }) => ({
          ...place,
          quantity: formatQuantity(quantity),
        })),
        prices: sample(prices),
        values: sample(values),
        changes: changes.slice(0, MAX_CHANGES).map(({ change, quantity, ...item }) => ({
          ...item,
          change: formatQuantity(change),
          quantity: formatQuantity(quantity),
        })),
        changeCount: changes.length,
      };
    },
  }),
  defineTool({
    name: "list_cash_flows",
    title: "列出出入金",
    description:
      "手动录入的投入和自动识别的充值、提现，新的在前。合计包含全部记录，不只是这一页。手动录入的有 contribution，用来 save_contribution 或 delete_contribution，其中 amount 为负表示取出。自动识别的有 target，用来 correct_cash_flow。",
    effect: "read",
    input: z.object({
      currency,
      ...filter,
      page: id.default(1),
      pageSize: id.max(100).default(20),
    }),
    async run({ db }, { currency, page, pageSize, ...requested }) {
      const { filter, flows, ...result } = await readConsistently(db, (tx) =>
        getCashFlows(tx, { currency, page, pageSize, ...toSearch(requested) }),
      );
      assertKnown(filter, requested);
      return {
        currency,
        ...result,
        flows: flows.map(({ key: _key, outgoing: _outgoing, target, entry, ...flow }) => ({
          ...flow,
          ...(entry ? { contribution: entry } : { target }),
        })),
      };
    },
  }),
  defineTool({
    name: "get_income",
    title: "看分红和利息",
    description:
      "分红、利息、税和手续费的合计，最近一年和有数据以来的都有，另有每月的收入和每个资产的分红。只有长桥和 IBKR 会给出这些记录。",
    effect: "read",
    input: z.object({ currency, ...filter }),
    async run(deps, { currency, ...requested }) {
      const report = await readInScope(deps, requested, (tx, scope) =>
        getIncomeReport(tx, currency, deps.findProvider, scope),
      );
      return { currency, ...report };
    },
  }),
  defineTool({
    name: "get_manual_account",
    title: "看手动账户的持仓",
    description:
      "一个手动录入的账户现在的持仓。修改时把 instrument 原样传给 save_manual_holding。没有价格时 value 为空。",
    effect: "read",
    input: z.object({ accountId: id, currency }),
    async run(deps, { accountId, currency }) {
      const account = await findAccount(deps, accountId);
      if (account.providerId !== manual.id) {
        throw new RefusedError(`“${account.name}”不是手动录入的，持仓用 list_holdings 看。`);
      }
      const holdings = await listManualHoldings(deps.db, accountId);
      return {
        id: account.id,
        name: account.name,
        currency,
        holdings: holdings.map(({ instrument, quantity, amount, price, value }) => ({
          instrument,
          // 修改时要填新的总数，所以数量不舍入。
          quantity: quantity?.toString(),
          amount: amount?.toString(),
          price: price && { ...price, value: price.value.toString() },
          value: value?.[currency],
        })),
      };
    },
  }),
  defineTool({
    name: "search_assets",
    title: "搜索资产",
    description:
      "按代码或名称搜索 A 股、港股、美股、场外基金、加密货币和现金，例如 600519、腾讯、人民币。把结果原样作为 instrument 传给 save_manual_holding。isPartial 为 true 时结果可能不全。",
    effect: "read",
    input: z.object({ query: z.string().trim().min(1).max(50) }),
    run: ({ fetch, signal }, { query }) => searchInstruments({ fetch, signal }, query),
  }),
];
