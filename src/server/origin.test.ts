import { expect, test } from "vite-plus/test";
import { publicOrigin } from "./origin";

test("优先用 APP_URL，其次是代理转发的地址，最后是请求地址", () => {
  const request = (headers = {}) => new Request("http://app:3000/sources?x=1", { headers });
  const forwarded = request({
    "x-forwarded-proto": "https, http",
    "x-forwarded-host": "portfolio.example.com",
  });
  const appUrl = "https://money.example.com";
  // 空字符串表示没有设置 APP_URL。
  expect(publicOrigin(request(), "")).toBe("http://app:3000");
  expect(publicOrigin(request({ "x-forwarded-proto": "https" }), "")).toBe("https://app:3000");
  expect(publicOrigin(forwarded, "")).toBe("https://portfolio.example.com");
  expect(publicOrigin(forwarded, appUrl)).toBe(appUrl);
});
