import { describe, expect, test } from "vite-plus/test";
import { parseEnv } from "./env";

describe("parseEnv", () => {
  test("接受 Postgres 连接地址", () => {
    const DATABASE_URL = "postgres://user:pass@localhost:5432/tickfolio";
    expect(parseEnv({ DATABASE_URL })).toEqual({ DATABASE_URL });
  });

  test("缺少或写错连接地址时指出变量名", () => {
    expect(() => parseEnv({})).toThrow("DATABASE_URL");
    expect(() => parseEnv({ DATABASE_URL: "https://example.com" })).toThrow("DATABASE_URL");
  });
});
