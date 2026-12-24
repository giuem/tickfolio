import { createHash } from "node:crypto";
import { Decimal } from "../../decimal";
import type { PositionSnapshot, ProviderPosition } from "../types";
import { chainName, contractsOn, instrumentOf } from "./tokens";
import type { Fungible, ZerionPosition } from "./zerion";

export interface Wallet {
  address: string;
  positions: ZerionPosition[];
  total: Decimal;
}

const chainOf = ({ relationships }: ZerionPosition) => relationships.chain.data.id;
/** 类型为空时文档没有说明含义，按钱包里的代币处理。 */
const isToken = ({ attributes }: ZerionPosition) =>
  (attributes.position_type ?? "wallet") === "wallet";
/** 数量和金额都是正数，负债要取反。 */
const signed = ({ attributes }: ZerionPosition, amount: Decimal) =>
  attributes.position_type === "loan" ? amount.neg() : amount;

/**
 * 去掉重复计算的代币，规则来自官方文档的 Deduplicating share tokens：
 * displayable 为 false 的，Zerion 自己也不计入总额；
 * 同一条链上，已经作为某个仓位的 receipt 出现的，仓位里的底层资产就是它。
 */
function withoutDuplicates(positions: ZerionPosition[]) {
  const counted = positions.filter(({ attributes }) => attributes.flags.displayable);
  const contractKeys = (position: ZerionPosition, token: Fungible) =>
    contractsOn(chainOf(position), token).map((address) => `${chainOf(position)}:${address}`);
  const receipts = new Set(
    counted.flatMap((position) => {
      const receipt = position.attributes.receipt?.fungible_info;
      return receipt ? contractKeys(position, receipt) : [];
    }),
  );
  return counted.filter(
    (position) =>
      !isToken(position) ||
      !contractKeys(position, position.attributes.fungible_info).some((key) => receipts.has(key)),
  );
}

/**
 * 返回每一条属于哪个仓位。一般按 group_id 分。
 * 文档没有说存款和借款的 group_id 相同，所以借贷按市场归在一起，附带的奖励跟着走。
 */
function groupKeys(positions: ZerionPosition[]) {
  const markets = new Map<string, unknown[]>();
  for (const position of positions) {
    const { protocol, protocol_module, market_id, proxy, group_id } = position.attributes;
    if (protocol_module !== "lending") continue;
    const market = ["lending", chainOf(position), protocol, market_id, proxy?.address];
    markets.set(group_id ?? position.id, market);
  }
  return (position: ZerionPosition) => {
    const id = position.attributes.group_id ?? position.id;
    return markets.get(id) ?? [chainOf(position), id];
  };
}

function convert({ address, positions }: Wallet): ProviderPosition[] {
  const keyOf = groupKeys(positions);
  return withoutDuplicates(positions).map((position) => {
    const { attributes, relationships } = position;
    const { quantity, value, price, fungible_info, application_metadata, protocol } = attributes;
    const chain = chainOf(position);
    // 分组的键会发到浏览器，不直接写地址。
    const key = createHash("sha256").update(JSON.stringify([address, ...keyOf(position)]));
    const name = application_metadata?.name ?? protocol ?? "DeFi";
    return {
      instrument: instrumentOf(fungible_info, chain, relationships.fungible.data.id),
      quantity: signed(position, quantity.numeric),
      // value 为空说明没有可靠的价格，这时 price 即使有也不能用。
      ...(value && price && { price }),
      ...(!isToken(position) && {
        group: { key: key.digest("hex").slice(0, 32), name: `${name}（${chainName(chain)}）` },
      }),
    };
  });
}

export function toSnapshot(wallets: Wallet[]): PositionSnapshot {
  const owned = new Set(wallets.map(({ address }) => address));
  let total = Decimal.sum(0, ...wallets.map((wallet) => wallet.total));
  const positions = wallets.flatMap((wallet) => {
    // 代持合约自己也填进来时，同一个仓位会出现在两个地址下，只留合约那边的。
    const isCountedElsewhere = ({ attributes: { proxy } }: ZerionPosition) =>
      proxy != null && proxy.address !== wallet.address && owned.has(proxy.address);
    for (const position of wallet.positions.filter(isCountedElsewhere)) {
      total = total.minus(signed(position, position.attributes.value ?? new Decimal(0)));
    }
    return convert({
      ...wallet,
      positions: wallet.positions.filter((position) => !isCountedElsewhere(position)),
    });
  });
  return {
    accountIds: [...owned],
    positions: positions.filter((item) => "quantity" in item && !item.quantity.isZero()),
    reportedTotal: { amount: total, currency: "USD" },
  };
}
