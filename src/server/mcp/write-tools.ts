import { z } from "zod";
import { entryRequest, isListed, recordEntry } from "../accounts/entry";
import { accountSettings, updateSettings } from "../accounts/manage";
import { createManualAccount } from "../accounts/manual";
import { requestAllSyncs, requestSync } from "../accounts/request-sync";
import { findAccount } from "../accounts/sync";
import { toDay } from "../calendar";
import { RefusedError, tagName } from "../input";
import { correctCashFlow, correctionRequest } from "../portfolio/cash-flows";
import {
  contributionRequest,
  loadTargets,
  recordContribution,
  removeContribution,
} from "../portfolio/contributions";
import { deleteTag, listTags, saveTag, setAccountTags, tagRequest } from "../portfolio/tags";
import type { InstrumentRef } from "../providers/types";
import { assertAccepted, defineTool, type ToolDeps } from "./tool";

const id = z.number().int().positive();

/** 页面上的表单不会让人这样填。 */
function assertFits({
  instrument,
  mode,
  price,
}: {
  instrument: InstrumentRef;
  mode: string;
  price?: string;
}) {
  if (instrument.kind === "other") {
    if (mode === "quantity" && price === undefined) {
      throw new RefusedError("自定义资产没有行情，要填 price，或者用 amount 只填总金额。");
    }
    return;
  }
  // 指数也有行情，但只用来比较收益率，不能持有。
  if (instrument.kind === "index" || !isListed(instrument)) {
    throw new RefusedError(
      "没有这个资产的行情。instrument 要原样用 search_assets 或 get_manual_account 返回的，自定义资产的 kind 填 other。",
    );
  }
  if (mode !== "quantity" || price !== undefined) {
    throw new RefusedError("有行情的资产只填数量，价格会自动更新，不能填 price 或总金额。");
  }
}

/** 投入算在哪里，以及从哪天起自动识别充值和提现。 */
async function findTarget(
  { db, findProvider }: ToolDeps,
  { tagId, accountId }: z.infer<typeof contributionRequest>["target"],
) {
  const { tags, accounts, since } = await loadTargets(db, findProvider);
  if (tagId === null && accountId === null) return { since };
  const target =
    tagId === null
      ? accounts.find(({ id }) => id === accountId)
      : tags.find(({ id }) => id === tagId);
  if (!target) {
    throw new RefusedError(
      tagId === null ? `没有这个账户：${accountId}` : `没有这个标签：${tagId}`,
    );
  }
  return target;
}

async function findTag({ db }: ToolDeps, tagId: number) {
  const tag = (await listTags(db)).find(({ id }) => id === tagId);
  if (!tag) throw new RefusedError(`没有这个标签：${tagId}`);
  const { id, name, description, own } = tag;
  return { id, name, description, ...own };
}

export const writeTools = [
  defineTool({
    name: "create_manual_account",
    title: "新建手动账户",
    description:
      "新建一个手动录入的账户，返回 accountId，再用 save_manual_holding 录入持仓。连接交易所、券商和钱包只能由用户在页面上操作。",
    effect: "add",
    input: accountSettings.pick({ name: true }),
    run: async ({ db }, { name }) => ({ accountId: await createManualAccount(db, name) }),
  }),
  defineTool({
    name: "save_manual_holding",
    title: "录入手动账户的持仓",
    description:
      "记下手动账户从某天起持有多少某个资产，用来添加、修改和清零。可以补录以前的日期，那天之前的记录不变。有行情的资产只填数量，instrument 先用 search_assets 查。没有行情的自定义资产 kind 填 other，symbol 和 name 都填名称，再填数量和 price，或者用 amount 只填总金额。",
    effect: "change",
    input: entryRequest.extend({
      day: entryRequest.shape.day
        .optional()
        .describe("从哪天开始是这个数量，格式 YYYY-MM-DD。不填是今天。"),
    }),
    async run(deps, { day = toDay(new Date()), ...entry }) {
      assertFits(entry);
      assertAccepted((await recordEntry(deps, { ...entry, day })).error);
      return { accountId: entry.accountId, day };
    },
  }),
  defineTool({
    name: "save_contribution",
    title: "录入投入",
    description:
      "录入投进投资账户或者从里面取出的钱。给出 id 时修改以前录入的那一笔，全部内容都要重新给出。cashFlowsSince（见 list_accounts）起的充值和提现会自动识别，再录会算两次，只补录没有识别到的，这时 coversPast 填 false。更早的日期总是按接入以前投的算。",
    effect: "change",
    input: contributionRequest,
    async run(deps, { coversPast, ...entry }) {
      const { since } = await findTarget(deps, entry.target);
      const isBefore = since === undefined || entry.date < since;
      const saved = await recordContribution(deps, {
        ...entry,
        coversPast: isBefore || coversPast,
      });
      if ("error" in saved) throw new RefusedError(saved.error);
      return saved;
    },
  }),
  defineTool({
    name: "delete_contribution",
    title: "删除投入",
    description:
      "删除一笔手动录入的投入，返回删除的内容，删错了可以照着重新录入。id 是 list_cash_flows 里 contribution 的 id。",
    effect: "change",
    input: z.object({ id }),
    async run({ db }, { id }) {
      const removed = await removeContribution(db, id);
      if (!removed) throw new RefusedError(`没有这笔投入：${id}`);
      const { createdAt: _createdAt, ...deleted } = removed;
      return { deleted };
    },
  }),
  defineTool({
    name: "correct_cash_flow",
    title: "更正出入金的归类",
    description:
      "更正一笔自动识别的出入金属于哪一类，会重算收益，不改变资产。target 原样用 list_cash_flows 返回的。",
    effect: "change",
    input: correctionRequest,
    run: (deps, { target, category }) => correctCashFlow(deps, target, category),
  }),
  defineTool({
    name: "save_tag",
    title: "新建或修改标签",
    description:
      "标签用来给账户分组，名称用 / 分级，例如“加密货币/DeFi”，没有的上级会自动新建。给出 id 时修改，没有给出的内容不变，改名时下级一起改。",
    effect: "change",
    input: tagRequest.partial({ color: true, icon: true, description: true }),
    async run(deps, { id, ...input }) {
      const { color, icon, description } = id
        ? await findTag(deps, id)
        : { color: null, icon: null, description: "" };
      assertAccepted(await saveTag(deps.db, { id, color, icon, description, ...input }));
      const saved = (await listTags(deps.db)).find(({ name }) => name === input.name)!;
      return findTag(deps, saved.id);
    },
  }),
  defineTool({
    name: "delete_tag",
    title: "删除标签",
    description:
      "删除一个标签，账户不受影响。还有下级标签，或者有投入录在上面时不能删除。返回删除的内容。",
    effect: "change",
    input: z.object({ id }),
    async run(deps, { id }) {
      const deleted = await findTag(deps, id);
      assertAccepted(await deleteTag(deps.db, id));
      return { deleted };
    },
  }),
  defineTool({
    name: "set_account_tags",
    title: "设置账户的标签",
    description:
      "把一个账户的标签整个换成给出的这些，空数组是全部去掉。填标签的完整名称，还没有的会自动新建。",
    effect: "change",
    input: z.object({ accountId: id, tags: z.array(tagName).max(20) }),
    async run(deps, { accountId, tags }) {
      await findAccount(deps, accountId);
      await setAccountTags(deps.db, accountId, tags);
      const saved = await listTags(deps.db);
      return {
        tags: saved.flatMap(({ name, accountIds }) =>
          accountIds.includes(accountId) ? [name] : [],
        ),
      };
    },
  }),
  defineTool({
    name: "update_account",
    title: "修改账户的设置",
    description:
      "修改账户的名称、自动更新的频率，或者要不要记录出入金，没有给出的不变。改了要不要记录出入金时，全部历史会在后台重算。手动录入的账户只能改名称。",
    effect: "change",
    input: accountSettings
      .partial()
      .extend({ accountId: id })
      .refine(
        ({ accountId: _accountId, ...settings }) => Object.keys(settings).length > 0,
        "至少给出一项要修改的内容。",
      ),
    async run(deps, { accountId, ...settings }) {
      const { providerId } = await findAccount(deps, accountId);
      const isManual = deps.findProvider(providerId).auth.type === "none";
      if (isManual && (settings.schedule ?? settings.recordCashFlows) !== undefined) {
        throw new RefusedError("手动录入的账户只能改名称。");
      }
      await updateSettings(deps, accountId, settings);
      // 改了要不要记录出入金时要重算，不等下一轮。
      void deps.jobs.refreshNewInstruments();
      const { name, schedule, recordCashFlows } = await findAccount(deps, accountId);
      return { accountId, name, schedule, recordCashFlows };
    },
  }),
  defineTool({
    name: "sync_accounts",
    title: "更新账户",
    description:
      "马上从平台取一次最新的持仓。只是开始更新，过一会儿用 list_accounts 看结果，syncing 和 settling 都是 false 才算完成。problem 是没有开始更新的原因。",
    effect: "add",
    input: z.object({ accountId: id.optional().describe("要更新哪个账户。不填是全部。") }),
    async run(deps, { accountId }) {
      if (accountId === undefined) {
        return { accounts: await requestAllSyncs(deps.db, deps.jobs) };
      }
      const { id, name } = await findAccount(deps, accountId);
      return { accounts: [{ id, name, problem: await requestSync(deps.jobs, id) }] };
    },
  }),
];
