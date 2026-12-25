import { asc, desc, isNotNull } from "drizzle-orm";
import type { Transaction } from "../accounts/snapshots";
import { toDay } from "../calendar";
import { accounts, contributions } from "../db/schema";
import { Decimal } from "../decimal";
import type { DisplayCurrency } from "./calculate";
import { MarketData } from "./market-data";
import { accountSpan } from "./performance";
import { listTags, type Tag } from "./tags";

const ZERO = new Decimal(0);
const total = <T>(items: readonly T[], pick: (item: T) => Decimal) =>
  items.reduce((sum, item) => sum.plus(pick(item)), ZERO);

type ContributionRow = typeof contributions.$inferSelect;

/** 一笔手动录入的投入。 */
export interface Contribution extends Omit<ContributionRow, "createdAt"> {
  /** 按当天汇率换算成显示货币。取出为负，没有汇率时为空。 */
  value: Decimal | null;
  /** 算在哪些账户上，没有指定时是全部账户。一个都没有时，这笔投入暂不计入。 */
  covers: number[];
}

/** 所有手动录入的投入，新的在前。 */
export async function listContributions(
  tx: Transaction,
  currency: DisplayCurrency,
): Promise<Contribution[]> {
  const rows = await tx
    .select()
    .from(contributions)
    .orderBy(desc(contributions.date), desc(contributions.id));
  const tags = await listTags(tx);
  const everyone = await tx.select({ id: accounts.id }).from(accounts);
  const today = toDay(new Date());
  const market = await MarketData.load(
    tx,
    [],
    rows.at(-1)?.date ?? today,
    today,
    rows.map((row) => row.currency),
  );
  const coveredBy = ({ accountId, tagId }: ContributionRow) => {
    if (accountId !== null) return [accountId];
    if (tagId === null) return everyone.map(({ id }) => id);
    return tags.find(({ id }) => id === tagId)!.scope;
  };
  return rows.map(({ createdAt, ...row }) => ({
    ...row,
    value:
      market.convert(
        { amount: new Decimal(row.amount), currency: row.currency },
        row.date,
        currency,
      ) ?? null,
    covers: coveredBy({ createdAt, ...row }),
  }));
}

/**
 * 筛选标签时，算在这个标签或它的下级上的，以及算在标签下某个账户上的。
 * 不包括没有指定的，以及算在上级上的。不筛选时是全部。
 */
export const contributionsIn = (items: readonly Contribution[], tag: Tag | undefined) =>
  items.filter(
    ({ tagId, accountId }) =>
      !tag ||
      (tagId !== null && tag.tagIds.includes(tagId)) ||
      (accountId !== null && tag.scope.includes(accountId)),
  );

/** 某个账户从接入到 through 为止。 */
interface AccountFigures {
  accountId: number;
  name: string;
  value: Decimal;
  /** 接入后自动识别的净投入。 */
  recorded: Decimal;
  /** 接入时已有的，以及之后标为已有的资产。 */
  existing: Decimal;
}

/**
 * 投入 = 手动录入的 + 接入后自动识别的。
 * 没有录过以前投入的账户，不知道当初投了多少，所以把接入时已有的资产当作起点，收益从接入时算起。
 * 投入 + 接入时已有 + 总收益 = 现在的资产。
 */
function summarize(items: readonly AccountFigures[], entries: readonly Contribution[]) {
  const ids = new Set(items.map((item) => item.accountId));
  const counted = entries.filter(({ covers }) => covers.some((id) => ids.has(id)));
  const covered = new Set(counted.flatMap(({ covers, coversPast }) => (coversPast ? covers : [])));
  const uncovered = items.filter(
    ({ accountId, existing }) => !covered.has(accountId) && !existing.isZero(),
  );
  const value = total(items, (item) => item.value);
  const invested = total(counted, (entry) => entry.value ?? ZERO).plus(
    total(items, (item) => item.recorded),
  );
  const existing = total(uncovered, (item) => item.existing);
  const base = invested.plus(existing);
  const gain = value.minus(base);
  return {
    value,
    invested,
    /** 没有录过以前投入的账户，接入时已有的资产。 */
    existing,
    gain,
    /** 总收益占投入的比例。取出的比投入的多时没有意义。 */
    rate: base.gt(0) ? gain.div(base).toDecimalPlaces(6).toString() : null,
    /** 还没有录以前投入的账户。 */
    uncovered: uncovered.map(({ name }) => name),
  };
}

export type InvestedSummary = ReturnType<typeof summarize>;

/** 现在筛选的范围，以及其中每个标签的投入和总收益。筛选标签时，只列出它的下级。 */
export async function getInvested(
  tx: Transaction,
  currency: DisplayCurrency,
  /** 筛选范围里的每日数据的合计，一个账户可以有几行。 */
  totals: readonly { accountId: number; value: Decimal; netFlow: Decimal; existing: Decimal }[],
  selected: Tag | undefined,
) {
  const totalsOf = Map.groupBy(totals, ({ accountId }) => accountId);
  const names = await tx
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .orderBy(asc(accounts.id));
  const figures = names.flatMap(({ id, name }): AccountFigures[] => {
    const rows = totalsOf.get(id);
    if (!rows) return [];
    const existing = total(rows, (row) => row.existing);
    return [
      {
        accountId: id,
        name,
        value: total(rows, (row) => row.value),
        recorded: total(rows, (row) => row.netFlow).minus(existing),
        existing,
      },
    ];
  });
  const entries = await listContributions(tx, currency);
  const listed = (await listTags(tx)).filter(
    ({ id, scope }) =>
      scope.length > 0 && (!selected || (id !== selected.id && selected.tagIds.includes(id))),
  );
  const summaryOf = (tag: Tag | undefined) =>
    summarize(
      figures.filter((item) => !tag || tag.scope.includes(item.accountId)),
      contributionsIn(entries, tag),
    );
  return {
    ...summaryOf(selected),
    tags: listed.map((tag) => ({
      id: tag.id,
      name: tag.name,
      label: tag.label,
      color: tag.color,
      icon: tag.icon,
      /** 在列出的标签里是第几级，从 0 开始。 */
      depth: selected ? tag.depth - selected.depth - 1 : tag.depth,
      ...summaryOf(tag),
    })),
  };
}

/** 每个账户从哪天起有数据。 */
export async function loadStarts(tx: Transaction) {
  const span = accountSpan(tx);
  const rows = await tx
    .select({ id: accounts.id, first: span.first })
    .from(accounts)
    .innerJoinLateral(span, isNotNull(span.first));
  return new Map(rows.map(({ id, first }) => [id, first!]));
}
