import { expect, test, vi } from "vite-plus/test";
import { checkHealth } from "./health";

test("数据库可用时返回 200", async () => {
  expect(await checkHealth(async () => {})).toEqual({ status: 200, body: { status: "ok" } });
});

test("数据库不可用时返回 503，且不泄露错误详情", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const result = await checkHealth(() => Promise.reject(new Error("password=secret")));
  expect(result).toEqual({ status: 503, body: { status: "database_unavailable" } });
  log.mockRestore();
});
