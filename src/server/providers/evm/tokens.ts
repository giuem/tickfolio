import { currencyRef } from "../exchange/currency";
import type { InstrumentRef } from "../types";
import type { Fungible } from "./zerion";

/**
 * 和交易所里的同一资产合并，用交易所行情的代币。键是“链:合约地址”，原生币没有合约地址。
 * 名称和代码谁都可以取，所以只认合约地址。
 * WETH 这类包装币随时能在合约里 1:1 换回原生币，算成原生币。WBTC 要靠托管方兑付，不算成 BTC。
 */
const EXCHANGE_ASSETS: Record<string, string> = {
  "ethereum:": "ETH",
  "ethereum:0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "ETH",
  "binance-smart-chain:": "BNB",
  "binance-smart-chain:0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c": "BNB",
  "polygon:": "POL",
  "polygon:0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270": "POL",
  "ethereum:0x455e53cbb86018ac2b8092fdcd39d8444affc3f6": "POL",
  "avalanche:": "AVAX",
  "avalanche:0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7": "AVAX",
  "ethereum:0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": "WBTC",
  "ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7": "USDT",
  "ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC",
  "ethereum:0x4c9edd5852cd905f086c759e8383e09bff1e68b3": "USDE",
};

/** 只列按编号猜不出来的。 */
const CHAIN_NAMES: Record<string, string> = {
  "binance-smart-chain": "BNB Chain",
  hyperevm: "HyperEVM",
  megaeth: "MegaETH",
  okbchain: "X Layer",
  world: "World Chain",
  xdai: "Gnosis",
  "zksync-era": "ZKsync Era",
};

export const chainName = (chain: string) =>
  CHAIN_NAMES[chain] ??
  chain
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

/** 代币的名称由发行人随便填。数据库存不了 NUL，索引也放不下太长的文字。 */
const clean = (text: string) =>
  Array.from(text.replace(/\p{C}/gu, "").trim()).slice(0, 50).join("");

/** 代币在这条链上的合约地址，原生币没有。 */
export const contractsOn = (chain: string, { implementations }: Fungible) =>
  implementations.flatMap(({ chain_id, address }) =>
    chain_id === chain && address ? [address] : [],
  );

export function instrumentOf(fungible: Fungible, chain: string, fungibleId: string): InstrumentRef {
  const { implementations } = fungible;
  // Zerion 把同一代币在各条链上的合约归在一起，所以别的链上的 USDC 也能靠以太坊的地址认出来。
  const known = implementations
    .map(({ chain_id, address }) => EXCHANGE_ASSETS[`${chain_id}:${address ?? ""}`])
    .find((symbol) => symbol !== undefined);
  if (known) return currencyRef(known);
  const symbol = clean(fungible.symbol);
  const name = clean(fungible.name) || symbol || "未命名代币";
  const isListed = implementations.some(({ chain_id }) => chain_id === chain);
  return {
    kind: "crypto",
    market: chain,
    symbol,
    name: `${name}（${chainName(chain)}）`,
    currency: "USD",
    // 找不到这条链上的合约时用 Zerion 的编号，避免和同名代币混在一起。
    contractAddress: isListed ? contractsOn(chain, fungible)[0] : fungibleId,
  };
}
