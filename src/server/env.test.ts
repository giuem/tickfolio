import { describe, expect, test } from "vite-plus/test";
import { parseEnv } from "./env";

const valid = {
  DATABASE_URL: "postgres://user:pass@localhost:5432/tickfolio",
  CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
};

describe("parseEnv", () => {
  test("接受 Postgres 连接地址和 32 字节密钥", () => {
    expect(parseEnv(valid)).toEqual({ ...valid, CREDENTIALS_KEY: Buffer.alloc(32, 7) });
  });

  test("缺少或写错时指出变量名", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: undefined })).toThrow("DATABASE_URL");
    expect(() => parseEnv({ ...valid, DATABASE_URL: "https://example.com" })).toThrow(
      "DATABASE_URL",
    );
    expect(() => parseEnv({ ...valid, CREDENTIALS_KEY: undefined })).toThrow("CREDENTIALS_KEY");
    expect(() => parseEnv({ ...valid, CREDENTIALS_KEY: "c2hvcnQ=" })).toThrow("32 字节");
  });

  test("APP_URL 可以不填，填了只保留协议和域名", () => {
    expect(parseEnv({ ...valid, APP_URL: "" }).APP_URL).toBeUndefined();
    expect(parseEnv({ ...valid, APP_URL: "https://a.example/" }).APP_URL).toBe("https://a.example");
    expect(() => parseEnv({ ...valid, APP_URL: "a.example" })).toThrow("APP_URL");
  });
});
