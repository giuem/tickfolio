import { expect, test } from "vite-plus/test";
import { DOT, findIcon, TAG_ICONS } from "./tag-icons";

test("图标的名称和显示的名称都不重复，圆点不算图标", () => {
  expect(new Set(TAG_ICONS.map(({ name }) => name)).size).toBe(TAG_ICONS.length);
  expect(new Set(TAG_ICONS.map(({ label }) => label)).size).toBe(TAG_ICONS.length);
  expect(findIcon(DOT)).toBeUndefined();
  expect(findIcon("circle")?.svg).toBe('<circle cx="12" cy="12" r="10"/>');
});
