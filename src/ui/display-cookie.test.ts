import { expect, test } from "vite-plus/test";
import { parseDisplay, serializeDisplay } from "./display-cookie";

test("写入后能读回来，读不出时用默认值", () => {
  const settings = { currency: "HKD", hidden: true } as const;
  const [cookie] = serializeDisplay(settings).split(";");
  expect(parseDisplay(`a=1; ${cookie}; b=2`)).toEqual(settings);
  expect(parseDisplay(cookie)).toEqual(settings);
  const fallback = { currency: "USD", hidden: false };
  for (const broken of [undefined, "", "tickfolio_display=EUR.1", `x${cookie}`]) {
    expect(parseDisplay(broken)).toEqual(fallback);
  }
});
