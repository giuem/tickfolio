import type { z } from "zod";
import type { SyncDeps } from "../accounts/sync";
import { RefusedError } from "../input";
import type { JobEngine } from "../jobs/engine";

export interface ToolDeps extends SyncDeps {
  jobs: Pick<
    JobEngine,
    "coverRates" | "refreshNewInstruments" | "requestSync" | "settleHistory" | "syncingAccounts"
  >;
}

export interface Tool<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  /** add 只新增。change 会覆盖或删除已有的内容，客户端通常会先问用户。 */
  effect: "read" | "add" | "change";
  input: Input;
  /** 返回值里的 Decimal 都当作金额，只保留两位小数，所以数量和单价要先转成字符串。 */
  run(deps: ToolDeps, input: z.output<Input>): Promise<unknown>;
}

/** 让 run 的参数类型跟着 input 走。 */
export const defineTool = <Input extends z.ZodObject>(tool: Tool<Input>): Tool => tool;

/** 页面用的函数把拒绝的原因作为返回值，工具要抛出来。 */
export function assertAccepted(problem: string | undefined) {
  if (problem !== undefined) throw new RefusedError(problem);
}
