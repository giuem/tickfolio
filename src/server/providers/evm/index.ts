import { z } from "zod";
import type { PositionProvider } from "../types";
import { toSnapshot } from "./positions";
import { connect } from "./zerion";

/** 粘贴多行时，输入框会去掉换行，所以遇到 0x 也断开。保存的是整理后的文字，要能再解析一次。 */
const addresses = z.string().transform((text, ctx) => {
  const items = text.split(/[\s,，;；、]+|(?=0x)/i).filter(Boolean);
  if (items.length === 0 || !items.every((item) => /^0x[0-9a-f]{40}$/i.test(item))) {
    ctx.addIssue({ code: "custom", message: "不是有效的钱包地址" });
    return z.NEVER;
  }
  return [...new Set(items.map((item) => item.toLowerCase()))].join(" ");
});
const credentials = z.object({ addresses, apiKey: z.string().trim().min(1) });

const help = `填写 0x 开头的钱包地址，不支持 ENS 域名。只需要公开地址，不要填写私钥或助记词。

每个地址是一个单独的账户。想合起来看时，给它们加上同一个标签。

地址会发送给 Zerion，由它查询各条链上的代币和 DeFi 仓位。API key 可以免费申请：在 dashboard.zerion.io 注册，然后新建一个 API key。免费版每天可以请求 2000 次。

- 只包括 EVM 链。NFT、Solana 和比特币不包括在内，有些链只有代币，没有 DeFi 仓位。
- 没有可靠价格的代币会列出来，但不计入总资产。垃圾代币不显示。
- 跨链途中的资产查不到，到账前总资产会暂时减少。
- DeFi 代持合约（例如 DSProxy）里的仓位已经算在你的钱包里，不要再填合约的地址，否则会重复计算。
- 出入金按持仓变化推算。DeFi 的利息和奖励会记成入金，单独的 gas 费会记成出金，可以在出入金页面改记为收益或亏损。`;

export const evm: PositionProvider<z.infer<typeof credentials>> = {
  id: "evm",
  name: "EVM 钱包",
  auth: {
    type: "fields",
    schema: credentials,
    fields: [
      {
        name: "addresses",
        label: "钱包地址",
        placeholder: "0x…",
        // 几个地址可能连在一起，后面紧跟着下一个 0x 也算结束。
        itemPattern: "0x[0-9a-f]{40}(?=0x|[^0-9a-z]|$)",
      },
      { name: "apiKey", label: "Zerion API key", secret: true },
    ],
  },
  help,
  quotaNote: "DeFi 查询另有上限，不包含在内。",
  // DeFi 查询只能用月额度的 25%，免费版折合每天约 500 次。每 10 分钟更新一次时，一个地址每天用 144 次。
  schedule: { every: 6 * 60, minInterval: 10 },

  async fetchPositions(ctx) {
    const zerion = connect(ctx);
    // 新连接的账户只有一个地址。以前的可能有几个，仍然合在一起更新。
    const owned = ctx.credentials.addresses.split(" ");
    const wallets = owned.map(async (address, index) => {
      const label = owned.length > 1 ? `第 ${index + 1} 个地址` : "这个地址";
      const positions = await zerion.positions(address, label);
      return { address, positions, total: await zerion.total(address, label) };
    });
    const snapshot = toSnapshot(await Promise.all(wallets));
    return { ...snapshot, quota: zerion.quota() };
  },
};
