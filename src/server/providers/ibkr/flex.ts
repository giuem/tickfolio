import { setTimeout as sleep } from "node:timers/promises";
import { CredentialsError, RateLimitedError, TemporaryError } from "../errors";
import { requestText } from "../http";
import type { Context } from "../types";
import { findChild, parseXml, type XmlElement } from "./xml";

const SERVICE = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService";
/** 不带 User-Agent 会被拒绝，官方要求写技术名称和版本。 */
const headers = { "user-agent": `Node.js/${process.versions.node}` };

const MINUTE = 60_000;
/** 每个 Token 每分钟最多 10 次请求。 */
const INTERVAL = 7_000;
/** 任务最长 10 分钟，这里留出余量。 */
const POLL_TIMEOUT = 5 * MINUTE;
/** 官方没有说明 1025 会持续多久，实际反馈是几小时。 */
const LOCKOUT = 6 * 60 * MINUTE;

/** 需要用户处理的错误。反复用错误的凭证请求会被锁定 IP，所以不能重试。 */
const rejections: Record<string, string> = {
  "1010": "这个 Query 是旧格式，请新建一个 Activity Flex Query。",
  "1011": "Flex Web Service 没有启用，请在 Flex Web Service Configuration 里打开。",
  "1012": "Flex Token 已过期，请生成新的 Token。",
  "1013": "Flex Token 限制了 IP 地址，请改成这台服务器的地址，或者不限制。",
  "1014": "Query ID 无效。",
  "1015": "Flex Token 无效。生成新 Token 后，旧的会立即失效。",
  "1016": "Query 里的账户无效。",
  "1020": "IBKR 无法识别 Flex Token 或 Query ID，请检查是否填写完整。",
};

/** 官方说明为“稍后再试”的错误：报表还在生成，或者当天的数据还没有准备好。 */
const notReady = new Set(["1001", "1004", "1005", "1006", "1007", "1008", "1009", "1019", "1021"]);

/** 平台没有这段时间的报表，例如早于开户。 */
export class NoReportError extends TemporaryError {}

const after = (delay: number) => new Date(Date.now() + delay);

export type FlexContext = Pick<
  Context<{ token: string; queryId: string }>,
  "credentials" | "fetch" | "signal"
>;

/**
 * 每个 Token 下一次可以请求的时刻。补历史和日常更新可能同时进行，要共用额度。
 * 页面代码和启动插件会打包成两份模块，所以放在 globalThis 上。
 */
const shared = globalThis as { tickfolioFlexReadyAt?: Map<string, number> };
const readyAt = (shared.tickfolioFlexReadyAt ??= new Map());

async function waitTurn({ credentials: { token }, signal }: FlexContext) {
  const now = Date.now();
  const at = Math.max(now, readyAt.get(token) ?? 0);
  readyAt.set(token, at + INTERVAL);
  if (at > now) await sleep(at - now, undefined, { signal });
}

/** 请求一次。还没准备好时返回 undefined。 */
async function call(ctx: FlexContext, endpoint: string, params: Record<string, string>) {
  await waitTurn(ctx);
  const url = new URL(`${SERVICE}/${endpoint}`);
  url.search = new URLSearchParams({ t: ctx.credentials.token, v: "3", ...params }).toString();
  const { status, text } = await requestText(ctx, url, { headers });
  let root: XmlElement;
  try {
    root = parseXml(text);
  } catch (cause) {
    throw new TemporaryError(`IBKR 返回了无法识别的内容（${status}）。`, { cause });
  }
  const code = findChild(root, "ErrorCode")?.text;
  if (!code) return root;
  if (notReady.has(code)) return undefined;
  const rejection = rejections[code];
  if (rejection) throw new CredentialsError(rejection);
  if (code === "1018") throw new RateLimitedError("IBKR 请求过于频繁。", after(MINUTE));
  if (code === "1025") {
    throw new RateLimitedError("失败次数过多，IBKR 暂时拒绝了所有请求。", after(LOCKOUT));
  }
  if (code === "1003") throw new NoReportError("IBKR 没有这段时间的报表（1003）。");
  throw new TemporaryError(`IBKR 返回了错误 ${code}。`);
}

/** 报表的日期范围，包含两端，最长 365 天。 */
export interface ReportRange {
  from: string;
  to: string;
}

/** 让 IBKR 生成报表，等它完成后取回。不填 range 时用 Query 里设置的周期。 */
export async function downloadReport(ctx: FlexContext, range?: ReportRange): Promise<XmlElement> {
  const compact = (date: string) => date.replaceAll("-", "");
  const receipt = await call(ctx, "SendRequest", {
    q: ctx.credentials.queryId,
    ...(range && { fd: compact(range.from), td: compact(range.to) }),
  });
  if (!receipt) throw new TemporaryError("IBKR 暂时不能生成报表，稍后会重试。");
  const reference = findChild(receipt, "ReferenceCode")?.text;
  if (!reference) throw new TemporaryError("IBKR 没有返回报表编号。");
  const deadline = Date.now() + POLL_TIMEOUT;
  while (Date.now() < deadline) {
    const report = await call(ctx, "GetStatement", { q: reference });
    if (report) return report;
  }
  throw new TemporaryError("IBKR 还没有生成好报表，稍后会重试。");
}
