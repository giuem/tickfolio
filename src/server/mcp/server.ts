import { createMcpHandler, McpServer, type ToolAnnotations } from "@modelcontextprotocol/server";
import { RefusedError } from "../input";
import { walk } from "../portfolio/present";
import { toProviderError } from "../providers/errors";
import { checkKey } from "./keys";
import { readTools } from "./read-tools";
import type { Tool, ToolDeps } from "./tool";
import { writeTools } from "./write-tools";

const instructions = `这里是用户自己的投资组合。先用 list_accounts 看有哪些账户和标签，其他工具里的 id 都来自查询结果。
金额是十进制字符串，货币由 currency 指定，收入和流入为正。rate、share、drawdown 是比例，0.05 表示 5%。
日期按北京时间分界，格式是 YYYY-MM-DD。录入之前先查一下，不要重复录。`;

const annotationsOf: Record<Tool["effect"], ToolAnnotations> = {
  read: { readOnlyHint: true },
  add: { readOnlyHint: false, destructiveHint: false },
  change: { readOnlyHint: false, destructiveHint: true },
};

const serialize = (result: unknown) =>
  JSON.stringify(walk(result ?? { ok: true }, (amount) => amount.toDecimalPlaces(2).toString()));

/** 数据库的错误信息带有 SQL 和参数，只记日志，不给助手看。 */
function explain(tool: Tool, error: unknown) {
  if (error instanceof RefusedError || toProviderError(error) === error) return error;
  console.error(`工具 ${tool.name} 出错`, error);
  return new Error("出现意外错误，可能只完成了一部分。重试之前先查一下现在的数据。");
}

function createServer(deps: ToolDeps) {
  const server = new McpServer(
    { name: "tickfolio", version: "1.0.0" },
    // 工具是固定的，客户端不用等变化的通知。
    { instructions, capabilities: { tools: { listChanged: false } } },
  );
  for (const tool of [...readTools, ...writeTools]) {
    const { name, title, description, input: inputSchema } = tool;
    const annotations = annotationsOf[tool.effect];
    server.registerTool(name, { title, description, inputSchema, annotations }, async (input) => {
      try {
        return { content: [{ type: "text", text: serialize(await tool.run(deps, input)) }] };
      } catch (error) {
        throw explain(tool, error);
      }
    });
  }
  return server;
}

/** 给 AI 助手的 MCP 接口。每个请求都要带 key，登录的 Cookie 在这里没有用。 */
export async function handleMcp(deps: ToolDeps, request: Request) {
  if (!(await checkKey(deps.db, request))) {
    const headers = { "www-authenticate": "Bearer" };
    return new Response("需要有效的 key", { status: 401, headers });
  }
  return createMcpHandler(() => createServer(deps)).fetch(request);
}
