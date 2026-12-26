import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { decryptCredentials } from "../../accounts/credentials";
import { listAccounts } from "../../accounts/manage";
import { listQuotas } from "../../accounts/quotas";
import { replaceSharedCredentials } from "../../accounts/shared-credentials";
import { connectAccount, reconnectAccount, reusableInput, syncAccount } from "../../accounts/sync";
import { accounts, fxRates, instruments, prices } from "../../db/schema";
import { createTestDb } from "../../db/testing";
import { getHoldings } from "../../portfolio/holdings";
import { present } from "../../portfolio/present";
import { recomputeAccount } from "../../portfolio/recompute";
import { reconcile } from "../../portfolio/reconcile";
import { sourcesFor } from "../../prices/sources";
import { CredentialsError, RateLimitedError, TemporaryError, toProviderError } from "../errors";
import { createContext, describeProvider, replay, type Replies, summarize } from "../testing";
import type { PositionProvider } from "../types";
import { evm } from ".";

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }));
let keys = 0;
beforeEach(() => {
  vi.mocked(sleep).mockClear();
  // 同一个 key 的请求一起排队，所以每个测试用不同的 key。
  keys += 1;
  credentials.apiKey = single.apiKey = `zk_sample_0123456789_${keys}`;
});

// 官方文档示例里的公开地址。
const FIRST = "0x42b9df65b219b3dd36ff330a4dd8f327a6ada990";
const SECOND = "0x9026a229b535ecf0162dfe48fdeb3c75f7b2a7ae";
const PROXY = "0xabcdef1111111111111111111111111111111111";
const API = "GET api.zerion.io/v1/evm/wallets";
const credentials = { addresses: `${FIRST} ${SECOND}`, apiKey: "zk_sample_0123456789" };
const single = { ...credentials, addresses: FIRST };

type Token = { id: string; name: string; symbol: string; contracts: Record<string, string | null> };
const token = (symbol: string, contracts: Token["contracts"], name = symbol): Token => ({
  id: `id-${symbol}-${Object.values(contracts)[0] ?? "native"}`,
  name,
  symbol,
  contracts,
});
const ETH = token("ETH", { ethereum: null, base: null }, "Ethereum");
const WETH = token("WETH", {
  ethereum: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  base: "0x4200000000000000000000000000000000000006",
});
const USDC = token("USDC", {
  ethereum: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  base: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
});
const C_ETH = token("cETH", { ethereum: "0x4ddc2d193948926d02f9b1fe9e1daa0718270ed5" });
const LP = token("UNI-V2", { ethereum: "0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc" });
const FAKE_USDC = token("USDC", { base: "0xBad0000000000000000000000000000000000001" }, "USD Coin");
const OTHER_FAKE = token(
  "USDC",
  { base: "0xbad0000000000000000000000000000000000002" },
  "USD Coin",
);

const info = ({ name, symbol, contracts }: Token) => ({
  name,
  symbol,
  icon: null,
  flags: { verified: true },
  implementations: Object.entries(contracts).map(([chain_id, address]) => ({
    chain_id,
    address,
    decimals: 18,
  })),
});

interface Options {
  chain?: string;
  price?: number | null;
  value?: number | null;
  receipt?: Token;
  displayable?: boolean;
  [attribute: string]: unknown;
}

const waits = () => vi.mocked(sleep).mock.calls.map(([delay]) => delay!);

let serial = 0;
/** 字段取自官方文档的 OpenAPI，数值按需要改过。 */
function row(type: string | null, asset: Token, amount: string, options: Options = {}) {
  const { chain = "ethereum", price = 1, receipt, displayable = true, ...attributes } = options;
  serial += 1;
  return {
    type: "positions",
    id: `position-${serial}`,
    attributes: {
      parent: null,
      protocol: null,
      name: "Asset",
      position_type: type,
      quantity: { int: "0", decimals: 18, float: Number(amount), numeric: amount },
      value: price === null ? null : Number(amount) * price,
      price,
      changes: null,
      fungible_info: info(asset),
      flags: { displayable, is_trash: false },
      updated_at: "2026-12-24T00:00:00Z",
      ...(receipt && { receipt: { fungible_info: info(receipt), quantity: { numeric: "1" } } }),
      ...attributes,
    },
    relationships: {
      chain: { links: { related: "" }, data: { type: "chains", id: chain } },
      fungible: { links: { related: "" }, data: { type: "fungibles", id: asset.id } },
    },
  };
}
type Row = ReturnType<typeof row>;
const held = (asset: Token, amount: string, options?: Options) =>
  row("wallet", asset, amount, options);
const aave = (type: string, asset: Token, amount: string, options?: Options) =>
  row(type, asset, amount, {
    protocol: "Aave V3",
    protocol_module: "lending",
    application_metadata: { name: "Aave V3" },
    ...options,
  });
const pool = (asset: Token, amount: string, group_id: string, options?: Options) =>
  row("deposit", asset, amount, {
    protocol: "Uniswap V2",
    protocol_module: "liquidity_pool",
    group_id,
    ...options,
  });

const wallet = (address: string, rows: Row[], total = 0): Replies => ({
  [`${API}/${address}/positions/`]: { links: { self: "" }, data: rows },
  [`${API}/${address}/portfolio`]: {
    links: { self: "" },
    data: { type: "portfolio", id: address, attributes: { total: { positions: total } } },
  },
});

async function load(replies: Replies, input = single) {
  const { fetch, requests } = replay(replies);
  const snapshot = await evm.fetchPositions(createContext(input, fetch));
  return { ...snapshot, requests };
}
const loadRows = async (...rows: Row[]) => (await load(wallet(FIRST, rows))).positions;
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => toProviderError(error),
  );
/** 每组的代币和数量。 */
const groupsOf = (positions: Awaited<ReturnType<typeof loadRows>>) =>
  [...Map.groupBy(positions, ({ group }) => group?.key)]
    .filter(([key]) => key !== undefined)
    .map(([, members]) => [members[0]!.group!.name, summarize(members)]);

const unauthorized = {
  status: 401,
  body: {
    errors: [
      {
        title: "Unauthorized Error",
        detail: "The API key is invalid, please, make sure that you are using a valid key",
      },
    ],
  },
};
const throttled = (headers?: Record<string, string>) => ({
  status: 429,
  headers,
  body: { errors: [{ title: "Too many requests", detail: "Your request had been throttled" }] },
});
const preparing = (headers: Record<string, string> = { "retry-after": "10" }) =>
  new Response(
    JSON.stringify({ errors: [{ title: "Service is temporarily unavailable", detail: "" }] }),
    { status: 503, headers },
  );

describeProvider(evm, {
  credentials,
  replies: {
    ...wallet(FIRST, [
      held(ETH, "1.234567890123456789"),
      held(USDC, "100", { chain: "base" }),
      aave("deposit", WETH, "2", { group_id: "a" }),
      aave("loan", USDC, "1500", { group_id: "b" }),
    ]),
    ...wallet(SECOND, [held(ETH, "1"), held(FAKE_USDC, "7", { chain: "base", price: null })]),
  },
  accountIds: [FIRST, SECOND],
  expected: { "crypto:ETH": "4.234567890123456789", "crypto:USDC": "-1393" },
  credentialsRejected: unauthorized,
  rateLimited: throttled(),
});

describe("同一笔资产只算一次", () => {
  test("作为仓位凭证的代币不再算钱包代币，名称相同但链或合约不同的照算", async () => {
    const receipt = { receipt: C_ETH, group_id: "compound" };
    const elsewhere = token("cETH", { base: C_ETH.contracts.ethereum! });
    const impostor = token("cETH", { ethereum: "0xbad0000000000000000000000000000000000003" });
    const positions = await loadRows(
      aave("deposit", ETH, "0.0049", receipt),
      held(C_ETH, "0.2442"),
      held(elsewhere, "3", { chain: "base" }),
      held(impostor, "5"),
    );
    expect(summarize(positions)).toEqual({ "crypto:ETH": "0.0049", "crypto:cETH": "8" });
  });

  test("流动性池的两条带着同一个凭证，凭证去掉，两条底层资产都留下", async () => {
    const positions = await loadRows(
      pool(WETH, "1", "pool", { receipt: LP }),
      pool(USDC, "3000", "pool", { receipt: LP }),
      held(LP, "0.00005"),
    );
    expect(summarize(positions)).toEqual({ "crypto:ETH": "1", "crypto:USDC": "3000" });
  });

  test("Zerion 不计入总额的不算，也不能让它的凭证代币一起消失", async () => {
    const positions = await loadRows(
      held(USDC, "9", { displayable: false }),
      aave("deposit", ETH, "1", { receipt: C_ETH, displayable: false }),
      held(C_ETH, "50"),
    );
    expect(summarize(positions)).toEqual({ "crypto:cETH": "50" });
  });

  test("一个地址的凭证不影响另一个地址的代币", async () => {
    const { positions } = await load(
      {
        ...wallet(FIRST, [aave("deposit", ETH, "1", { receipt: C_ETH })]),
        ...wallet(SECOND, [held(C_ETH, "50")]),
      },
      credentials,
    );
    expect(summarize(positions)).toEqual({ "crypto:ETH": "1", "crypto:cETH": "50" });
  });

  test("代持合约自己也填进来时，仓位和总额都只算一次", async () => {
    const held = { proxy: { address: PROXY.toUpperCase().replace("0X", "0x") }, price: 2 };
    const replies = {
      ...wallet(FIRST, [aave("deposit", ETH, "10", held), aave("loan", USDC, "3", held)], 14),
      ...wallet(PROXY, [aave("deposit", ETH, "10"), aave("loan", USDC, "3")], 14),
    };
    const both = await load(replies, { ...credentials, addresses: `${FIRST} ${PROXY}` });
    expect(summarize(both.positions)).toEqual({ "crypto:ETH": "10", "crypto:USDC": "-3" });
    expect(both.reportedTotal!.amount.toString()).toBe("14");

    const alone = await load(replies);
    expect(summarize(alone.positions)).toEqual({ "crypto:ETH": "10", "crypto:USDC": "-3" });
    expect(alone.reportedTotal!.amount.toString()).toBe("14");
  });
});

describe("DeFi 仓位分组", () => {
  test("同一个借贷市场的存款、借款和奖励归成一组，负债为负", async () => {
    const positions = await loadRows(
      aave("deposit", ETH, "10", { group_id: "supply" }),
      aave("loan", USDC, "5000", { group_id: "debt" }),
      row("reward", USDC, "1.5", { protocol_module: "rewards", group_id: "supply" }),
      aave("deposit", USDC, "7", { chain: "base", group_id: "other chain" }),
      aave("deposit", USDC, "8", { market_id: "0xb3", group_id: "other market" }),
      held(ETH, "1"),
    );
    expect(groupsOf(positions)).toEqual([
      ["Aave V3（Ethereum）", { "crypto:ETH": "10", "crypto:USDC": "-4998.5" }],
      ["Aave V3（Base）", { "crypto:USDC": "7" }],
      ["Aave V3（Ethereum）", { "crypto:USDC": "8" }],
    ]);
    expect(positions.at(-1)!.group).toBeUndefined();
  });

  test("流动性池按 group_id 分开，没有编号的各自成组", async () => {
    const positions = await loadRows(
      pool(ETH, "1", "a"),
      pool(USDC, "3000", "a"),
      row("reward", USDC, "2", { protocol: "Uniswap V2", group_id: "a" }),
      pool(ETH, "4", "b"),
      row("staked", ETH, "5", { protocol: "Lido" }),
      row("locked", ETH, "6", { protocol: "Lido" }),
      row("investment", ETH, "7"),
    );
    expect(groupsOf(positions)).toEqual([
      ["Uniswap V2（Ethereum）", { "crypto:ETH": "1", "crypto:USDC": "3002" }],
      ["Uniswap V2（Ethereum）", { "crypto:ETH": "4" }],
      ["Lido（Ethereum）", { "crypto:ETH": "5" }],
      ["Lido（Ethereum）", { "crypto:ETH": "6" }],
      ["DeFi（Ethereum）", { "crypto:ETH": "7" }],
    ]);
  });

  test("两个地址在同一个池子里时分成两组，键里没有地址，再次更新时不变", async () => {
    const replies = {
      ...wallet(FIRST, [pool(ETH, "1", "same")]),
      ...wallet(SECOND, [pool(ETH, "2", "same")]),
    };
    const keys = async (addresses: string) =>
      (await load(replies, { ...credentials, addresses })).positions.map(({ group }) => group!.key);
    const [first, second] = await keys(`${FIRST} ${SECOND}`);
    expect(first).not.toBe(second);
    expect(`${first}${second}`).toMatch(/^[0-9a-f]{64}$/);
    expect(await keys(`${SECOND} ${FIRST}`)).toEqual([second, first]);
  });

  test("没有见过的仓位类型可能是负债，整次更新失败", async () => {
    await expect(loadRows(row("short", ETH, "1"))).rejects.toBeInstanceOf(TemporaryError);
  });
});

describe("代币的身份", () => {
  const refOf = async (asset: Token, chain = "ethereum") =>
    (await loadRows(held(asset, "1", { chain })))[0]!.instrument;
  const shared = (symbol: string) => ({ kind: "crypto", symbol, name: symbol, currency: "USD" });

  test("原生币、包装的原生币和主流稳定币用交易所里的同一个资产", async () => {
    expect(await refOf(ETH)).toEqual(shared("ETH"));
    expect(await refOf(ETH, "base")).toEqual(shared("ETH"));
    expect(await refOf(WETH)).toEqual(shared("ETH"));
    expect(await refOf(USDC, "base")).toEqual(shared("USDC"));
    const bnb = token("BNB", { "binance-smart-chain": null });
    expect(await refOf(bnb, "binance-smart-chain")).toEqual(shared("BNB"));
    const wbtc = token("WBTC", { ethereum: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599" });
    expect(await refOf(wbtc)).toEqual(shared("WBTC"));
    expect(
      sourcesFor({ market: "", contractAddress: null, ...shared("ETH"), kind: "crypto" }),
    ).not.toHaveLength(0);
  });

  test("同名代币按链和合约区分，拿不到交易所的行情", async () => {
    const fakes = [
      await refOf(FAKE_USDC, "base"),
      await refOf(OTHER_FAKE, "base"),
      await refOf(token("ETH", { ethereum: "0xbad0000000000000000000000000000000000004" })),
      await refOf(token("BTC", { base: "0xbad0000000000000000000000000000000000005" }), "base"),
    ];
    expect(fakes[0]).toEqual({
      kind: "crypto",
      market: "base",
      symbol: "USDC",
      name: "USD Coin（Base）",
      currency: "USD",
      contractAddress: "0xbad0000000000000000000000000000000000001",
    });
    expect(new Set(fakes.map((ref) => ref.contractAddress)).size).toBe(4);
    for (const { kind, symbol, market, contractAddress } of fakes) {
      const instrument = { kind, symbol, market: market!, contractAddress: contractAddress! };
      expect(sourcesFor(instrument)).toEqual([]);
    }
  });

  test("其他链的原生币没有合约地址，对不上合约的用 Zerion 的编号", async () => {
    const hype = await refOf(token("HYPE", { hyperevm: null }), "hyperevm");
    expect(hype).toMatchObject({ market: "hyperevm", name: "HYPE（HyperEVM）" });
    expect(hype.contractAddress).toBeUndefined();
    const bridged = token("AAVE", { ethereum: PROXY, base: FIRST });
    expect((await refOf(bridged, "base")).contractAddress).toBe(FIRST);
    const orphan = token("XYZ", { base: "0xbad0000000000000000000000000000000000006" });
    expect((await refOf(orphan, "arbitrum")).contractAddress).toBe(orphan.id);
  });

  test("合约地址缺失时不当成原生币", async () => {
    const broken = held(FAKE_USDC, "1");
    broken.attributes.fungible_info.implementations = [
      { chain_id: "ethereum", decimals: 18 },
    ] as never;
    await expect(loadRows(broken)).rejects.toBeInstanceOf(TemporaryError);
  });

  test("名称里的控制字符和过长的文字不会让数据库写入失败", async () => {
    const odd = { ...token("A\u0000B\u202e", { base: PROXY }), name: "🚀".repeat(3_000) };
    const ref = await refOf(odd, "base");
    expect(ref.symbol).toBe("AB");
    expect(ref.name).toBe(`${"🚀".repeat(50)}（Base）`);
    expect((await refOf({ ...odd, symbol: "", name: "\u0000" }, "base")).name).toBe(
      "未命名代币（Base）",
    );
  });
});

test("没有可靠价格时不带价格，有价格时用 Zerion 的单价", async () => {
  const positions = await loadRows(
    held(USDC, "5", { price: 0.9998 }),
    held(FAKE_USDC, "7", { chain: "base", value: null, price: 1 }),
    held(OTHER_FAKE, "8", { chain: "base", price: null }),
    held(ETH, "0"),
  );
  expect(positions.map((item) => "price" in item && item.price?.toString())).toEqual([
    "0.9998",
    false,
    false,
  ]);
});

test("数字全程保留原文，不丢精度", async () => {
  const replies = wallet(FIRST, [held(ETH, "123456789012345678.123456789012345678")]);
  const portfolio = `${API}/${FIRST}/portfolio`;
  replies[portfolio] =
    `{"data":{"attributes":{"total":{"positions":12345678901234567.123456789}}}}`;
  const { positions, reportedTotal } = await load(replies);
  expect(summarize(positions)["crypto:ETH"]).toBe("123456789012345678.123456789012345678");
  expect(reportedTotal!.amount.toString()).toBe("12345678901234567.123456789");
});

test("每个地址只发两个请求，请求里没有多余的信息，总额相加", async () => {
  const { requests, reportedTotal } = await load(
    { ...wallet(FIRST, [], 100.25), ...wallet(SECOND, [], -40) },
    credentials,
  );
  expect(reportedTotal).toMatchObject({ currency: "USD" });
  expect(reportedTotal!.amount.toString()).toBe("60.25");
  const token = Buffer.from(`${credentials.apiKey}:`).toString("base64");
  expect(requests).toHaveLength(4);
  for (const { url, init } of requests) {
    expect(init.headers).toEqual({ accept: "application/json", authorization: `Basic ${token}` });
    const isPositions = url.pathname.endsWith("/positions/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      currency: "usd",
      "filter[positions]": "no_filter",
      ...(isPositions && { "filter[trash]": "only_non_trash" }),
    });
  }
});

test("请求排队发出，每秒不超过 2 次", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-24T04:00:00Z"), toFake: ["Date"] });
  await load({ ...wallet(FIRST, []), ...wallet(SECOND, []) }, credentials);
  vi.useRealTimers();
  expect(waits()).toEqual([500, 1000, 1500]);
});

test("几个账户用同一个 key 时一起排队，不同的 key 互不影响", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-24T04:00:00Z"), toFake: ["Date"] });
  await Promise.all([
    load(wallet(FIRST, [])),
    load(wallet(SECOND, []), { ...single, addresses: SECOND }),
    load(wallet(PROXY, []), { addresses: PROXY, apiKey: `${single.apiKey}_other` }),
  ]);
  vi.useRealTimers();
  expect(waits().toSorted((a, b) => a - b)).toEqual([500, 500, 1000, 1500]);
});

describe("请求太快被限流", () => {
  const NOW = new Date("2026-12-24T04:00:00Z");
  /** 前几次请求返回 429，之后正常。 */
  const loadAfter = async (times: number, headers: Record<string, string>) => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    // 等待时让时钟一起往前走。
    vi.mocked(sleep).mockImplementation(async (delay) => {
      vi.setSystemTime(Date.now() + delay!);
    });
    let left = times;
    const { fetch, requests } = replay(wallet(FIRST, [held(ETH, "1")]), () => {
      left -= 1;
      const { status, body } = throttled();
      return left >= 0 ? new Response(JSON.stringify(body), { status, headers }) : undefined;
    });
    try {
      const { positions } = await evm.fetchPositions(createContext(single, fetch));
      return { positions, requests };
    } finally {
      vi.mocked(sleep).mockImplementation(async () => {});
      vi.useRealTimers();
    }
  };

  test("等一会儿再试，每次等得更久", async () => {
    const { positions, requests } = await loadAfter(3, { "RateLimit-Org-Day-Remaining": "1900" });
    expect(summarize(positions)).toEqual({ "crypto:ETH": "1" });
    expect(requests).toHaveLength(5);
    expect(waits()).toEqual([1_000, 2_000, 4_000, 500]);
  });

  test("平台说了要等多久时，至少等那么久", async () => {
    await loadAfter(1, { "retry-after": "7" });
    expect(waits()[0]).toBe(7_000);
    vi.mocked(sleep).mockClear();
    credentials.apiKey = single.apiKey = "zk_sample_another";
    await loadAfter(1, { "RateLimit-Org-Second-Reset": "3" });
    expect(waits()[0]).toBe(3_000);
  });

  test("一直被限流时放弃", async () => {
    const error = await failure(loadAfter(Infinity, {}));
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(waits()).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
  });

  test("一个地址被限流时，用同一个 key 的其他地址也先停下", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    let isFirst = true;
    const resumed: (() => void)[] = [];
    vi.mocked(sleep).mockImplementation(
      () => new Promise<void>((resolve) => resumed.push(resolve)),
    );
    const { fetch, requests } = replay({ ...wallet(FIRST, []), ...wallet(SECOND, []) }, () => {
      if (!isFirst) return undefined;
      isFirst = false;
      return new Response("{}", { status: 429, headers: { "retry-after": "10" } });
    });
    const loading = evm.fetchPositions(createContext(credentials, fetch));
    try {
      // 第一个地址被限流，第二个地址还在等自己的 500 毫秒。
      await vi.waitFor(() => expect(waits()).toEqual([500, 10_000]));
      vi.setSystemTime(NOW.getTime() + 500);
      resumed.shift()!();
      await vi.waitFor(() => expect(waits()).toEqual([500, 10_000, 10_000]));
      expect(requests).toHaveLength(1);
    } finally {
      vi.mocked(sleep).mockImplementation(async () => {});
      for (const resume of resumed) resume();
      await loading;
      vi.useRealTimers();
    }
  });
});

describe("数据还没有准备好", () => {
  const replies = wallet(FIRST, [held(ETH, "1")]);
  /** 前几次用准备好的响应代替。 */
  const loadAfter = async (...first: Response[]) => {
    const { fetch, requests } = replay(replies, () => first.shift());
    const snapshot = await evm.fetchPositions(createContext(single, fetch));
    return { snapshot, requests };
  };

  test("按 Retry-After 等待后重新请求，不返回空的持仓", async () => {
    const { snapshot, requests } = await loadAfter(
      preparing({ "retry-after": "17" }),
      preparing({}),
      new Response(JSON.stringify({ links: { self: "" }, data: [] }), { status: 202 }),
    );
    expect(summarize(snapshot.positions)).toEqual({ "crypto:ETH": "1" });
    expect(requests).toHaveLength(5);
    // 5 秒以下的是请求之间的间隔。
    expect(waits().filter((delay) => delay >= 5_000)).toEqual([17_000, 10_000, 10_000]);
  });

  test.each([
    ["一直没有准备好", () => preparing()],
    ["Retry-After 是 0", () => preparing({ "retry-after": "0" })],
    ["Retry-After 很小", () => preparing({ "retry-after": "0.001" })],
    ["要等很久", () => preparing({ "retry-after": "86400" })],
    ["一直返回 202", () => new Response(`{"links":{},"data":[]}`, { status: 202 })],
  ])("%s时放弃，等的时间有上限", async (_, reply) => {
    const { fetch, requests } = replay(replies, reply);
    const error = await failure(evm.fetchPositions(createContext(single, fetch)));
    expect(error).toBeInstanceOf(TemporaryError);
    expect(error!.message).toBe("Zerion 还没有准备好这个地址的数据，稍后会重试。");
    expect(requests.length).toBeLessThanOrEqual(25);
    expect(Math.max(0, ...waits())).toBeLessThanOrEqual(120_000);
  });
});

describe("错误", () => {
  const fail = async (reply: {
    status: number;
    headers?: Record<string, string>;
    body: unknown;
  }) => {
    const { fetch } = replay(
      {},
      () =>
        new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers }),
    );
    return failure(evm.fetchPositions(createContext(single, fetch)));
  };

  test("额度用完时等到重置，否则按 Retry-After", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T04:00:00Z"), toFake: ["Date"] });
    const retryAt = async (headers: Record<string, string>) => {
      const error = await fail(throttled(headers));
      expect(error).toBeInstanceOf(RateLimitedError);
      return [((error as RateLimitedError).retryAt.getTime() - Date.now()) / 1000, error!.message];
    };
    const day = { "RateLimit-Org-Day-Remaining": "0", "RateLimit-Org-Day-Reset": "3600" };
    const month = { "RateLimit-Org-Month-Remaining": "0", "RateLimit-Org-Month-Reset": "86400" };
    const spent = "这个 Zerion API key 的额度用完了，重置后会继续更新。";
    const busy = "Zerion 请求过于频繁，或者这个月的 DeFi 查询额度已经用完。";
    expect(await retryAt(day)).toEqual([3600, spent]);
    expect(await retryAt({ ...day, ...month })).toEqual([86400, spent]);
    expect(await retryAt({ ...day, "retry-after": "7200" })).toEqual([7200, spent]);
    const perIp = { "RateLimit-FreeOrgIP-Remaining": "0", "RateLimit-FreeOrgIP-Reset": "1800" };
    expect(await retryAt(perIp)).toEqual([1800, spent]);
    expect(await retryAt({ "retry-after": "50000" })).toEqual([50000, busy]);
    expect(await retryAt({ ...day, "RateLimit-Org-Day-Remaining": "12" })).toEqual([60, busy]);
    vi.useRealTimers();
  });

  test("没有认出 key 时要求付费，也算凭证失效", async () => {
    const body = { errors: [{ title: "Payment required", detail: "Provide an API key" }] };
    expect(await fail({ status: 402, body })).toBeInstanceOf(CredentialsError);
  });

  test("错误和它的起因里都没有地址和 key", async () => {
    const detail = `address ${FIRST} is not trackable, key ${credentials.apiKey}`;
    for (const status of [400, 401, 404, 422, 429, 500]) {
      const error = await fail({ status, body: { errors: [{ title: "Error", detail }] } });
      expect(error).toBeDefined();
      const written = `${error!.message} ${error!.stack} ${JSON.stringify(error!.cause)}`;
      expect(written).not.toContain(FIRST);
      expect(written).not.toContain(credentials.apiKey);
    }
    const rejected = await fail({ status: 400, body: { errors: [{ title: "", detail }] } });
    expect(rejected).toBeInstanceOf(TemporaryError);
    expect(rejected!.message).toBe("Zerion 拒绝了这个地址的查询（400）。");
  });

  test("响应以后要是分页，不能只取第一页", async () => {
    const replies = wallet(FIRST, []);
    const next = `https://api.zerion.io/v1/evm/wallets/${FIRST}/positions/?page=2`;
    replies[`${API}/${FIRST}/positions/`] = { links: { self: "", next }, data: [] };
    const error = await failure(load(replies));
    expect(error).toBeInstanceOf(TemporaryError);
    expect(error!.message).not.toContain(FIRST);
  });
});

describe("填写的地址", () => {
  const { auth } = evm as PositionProvider<typeof credentials>;
  const parse = (addresses: string) => {
    if (auth.type !== "fields") throw new Error("应该是填写凭证");
    return auth.schema.safeParse({ addresses, apiKey: " key " }).data;
  };

  test.each([
    `${FIRST} ${SECOND}`,
    `  ${FIRST},${SECOND}，`,
    `${FIRST}；${SECOND};${FIRST}`,
    // 输入框去掉换行后，几个地址会连在一起。
    `${FIRST}${SECOND}`,
    `0x${FIRST.slice(2).toUpperCase()}\n0X${SECOND.slice(2)}`,
  ])("识别分隔符，统一大小写并去重：%j", (text) => {
    const parsed = parse(text);
    expect(parsed).toEqual({ addresses: `${FIRST} ${SECOND}`, apiKey: "key" });
    // 保存后每次更新都会再解析一次。
    expect(parse(parsed!.addresses)).toEqual(parsed);
  });

  test.each(["", " , ", "vitalik.eth", FIRST.slice(0, -1), `${FIRST}0`, `${FIRST} vitalik.eth`])(
    "有一个不对就不接受：%j",
    (text) => expect(parse(text)).toBeUndefined(),
  );
});

describe("每个地址是一个账户", () => {
  const replies = {
    ...wallet(FIRST, [held(ETH, "1")], 1),
    ...wallet(SECOND, [held(ETH, "2")], 2),
    ...wallet(PROXY, [], 0),
  };
  const provider = evm as PositionProvider;
  const setup = async () => {
    const { fetch, requests } = replay(replies);
    const db = await createTestDb();
    const deps = { db, key: randomBytes(32), fetch, findProvider: () => provider };
    const connect = (name: string, input: unknown) =>
      connectAccount(deps, provider, { name }, input);
    return { deps, connect, requests };
  };
  const failOf = async (promise: Promise<unknown>) => (await failure(promise))?.message;

  test("再添加地址时可以沿用已有账户的 key", async () => {
    const { deps, connect } = await setup();
    const first = await connect("长期", single);
    const shared = await reusableInput(deps, provider, first);
    expect(shared).toEqual({ apiKey: single.apiKey });
    const second = await connect("日常", { ...shared, addresses: SECOND });
    const rows = (await deps.db.select().from(accounts)).toSorted((a, b) => a.id - b.id);
    const saved = rows.map((row) => decryptCredentials(row.credentials!, deps.key));
    expect(saved).toEqual([single, { ...single, addresses: SECOND }]);
    expect(rows.map((row) => row.reportedTotal)).toEqual(["1", "2"]);
    expect(await syncAccount(deps, second)).toBeUndefined();
    const listed = await listAccounts(deps, "USD");
    expect(listed.map(({ platformIds }) => platformIds)).toEqual([[FIRST], [SECOND]]);
  });

  test("所有钱包的 key 一起换，新 key 不能用时一个都不改", async () => {
    const { deps, connect, requests } = await setup();
    const ids = [
      await connect("正常", single),
      await connect("失效", { ...single, addresses: SECOND }),
      await connect("停用", { ...single, addresses: PROXY }),
    ];
    const read = async () =>
      (await deps.db.select().from(accounts)).toSorted((a, b) => a.id - b.id);
    const set = (id: number, values: Partial<typeof accounts.$inferInsert>) =>
      deps.db.update(accounts).set(values).where(eq(accounts.id, id));
    await set(ids[1]!, { status: "reauth_required", nextSyncAt: null, failureCount: 3 });
    await set(ids[2]!, { status: "disabled", nextSyncAt: null });
    const before = await read();

    const rejecting = {
      ...deps,
      fetch: replay({}, () => Response.json({}, { status: 401 })).fetch,
    };
    const rejected = replaceSharedCredentials(rejecting, provider, { apiKey: "wrong" });
    expect(await failure(rejected)).toBeInstanceOf(CredentialsError);
    await expect(replaceSharedCredentials(deps, provider, { apiKey: " " })).rejects.toThrow();
    expect(await read()).toEqual(before);

    const sent = requests.length;
    const fresh = { apiKey: `${single.apiKey}_new`, addresses: "不能改地址" };
    expect(await replaceSharedCredentials(deps, provider, fresh)).toBe(3);
    // 只试查了一个钱包。
    expect(requests).toHaveLength(sent + 2);
    const after = await read();
    expect(after.map((row) => decryptCredentials(row.credentials!, deps.key))).toEqual(
      [FIRST, SECOND, PROXY].map((addresses) => ({ apiKey: fresh.apiKey, addresses })),
    );
    expect(after.map((row) => row.status)).toEqual(["active", "active", "disabled"]);
    expect(after[0]!.nextSyncAt).toEqual(before[0]!.nextSyncAt);
    expect(after[1]).toMatchObject({ failureCount: 0, blockedUntil: null });
    expect(after[1]!.nextSyncAt).toBeInstanceOf(Date);
    expect(after[2]!.nextSyncAt).toBeNull();
  });

  test("记下 key 当天剩余的额度，额度用完时也记，换 key 后不留旧的", async () => {
    const { deps, connect } = await setup();
    const answer = (headers: Record<string, string>, status = 200) => {
      const { fetch } = replay(replies);
      const answering = async (...args: Parameters<typeof fetch>) => {
        const body = await (await fetch(...args)).text();
        return new Response(status === 200 ? body : "{}", { status, headers });
      };
      return { ...deps, fetch: answering as typeof fetch };
    };
    const daily = (remaining: string, reset = "3600") => ({
      "RateLimit-Org-Day-Limit": "2000",
      "RateLimit-Org-Day-Remaining": remaining,
      "RateLimit-Org-Day-Reset": reset,
    });
    const quotas = async (now = new Date()) =>
      listQuotas(await listAccounts(deps, "USD"), now).map(({ names, limit, remaining }) => ({
        names,
        limit,
        remaining,
      }));

    const first = await connect("长期", single);
    const second = await connect("日常", { ...single, addresses: SECOND });
    const other = { addresses: PROXY, apiKey: `${single.apiKey}_other` };
    const third = await connect("另一个 key", other);
    expect(await quotas()).toEqual([]);

    await syncAccount(answer(daily("1850")), first);
    await syncAccount(answer(daily("1848")), second);
    await syncAccount(answer(daily("7")), third);
    const names = ["长期", "日常"];
    const separate = { names: ["另一个 key"], limit: 2000, remaining: 7 };
    expect(await quotas()).toEqual([{ names, limit: 2000, remaining: 1848 }, separate]);
    const saved = JSON.stringify((await deps.db.select().from(accounts)).map((row) => row.quota));
    expect(saved).not.toContain(single.apiKey);

    vi.spyOn(console, "error").mockImplementation(() => {});
    const spent = await syncAccount(answer(daily("0"), 429), first);
    expect(spent).toBeInstanceOf(RateLimitedError);
    expect(await quotas()).toEqual([{ names, limit: 2000, remaining: 0 }, separate]);
    // 重置后还没有新的响应，不知道剩余多少。
    const tomorrow = new Date(Date.now() + 2 * 3_600_000);
    expect((await quotas(tomorrow))[0]).toEqual({ names, limit: 2000, remaining: undefined });

    const fresh = { apiKey: `${single.apiKey}_new` };
    await replaceSharedCredentials(answer(daily("1998")), provider, fresh);
    const all = [...names, "另一个 key"];
    expect(await quotas()).toEqual([{ names: all, limit: 2000, remaining: 1998 }]);
  });

  test("一个地址不能添加两次，一个账户不能填几个地址", async () => {
    const { deps, connect, requests } = await setup();
    const first = await connect("长期", single);
    const second = await connect("日常", { ...single, addresses: SECOND });
    const sent = requests.length;
    const added = "已经添加过了，是账户“长期”。";
    const upper = `0x${FIRST.slice(2).toUpperCase()}`;
    expect(await failOf(connect("又一个", { ...single, addresses: upper }))).toBe(added);
    expect(await failOf(reconnectAccount(deps, second, single))).toBe(added);
    expect(await failOf(connect("两个", credentials))).toContain("只能填一个钱包地址");
    expect(await failOf(reconnectAccount(deps, first, credentials))).toContain("只能填一个");
    expect(requests).toHaveLength(sent);

    await reconnectAccount(deps, first, single);
    expect(await deps.db.select().from(accounts)).toHaveLength(2);
  });
});

test("从连接到持仓页：DeFi 按净值显示，没有价格的列出来但不计入总额", async () => {
  const db = await createTestDb();
  const rows = [
    held(ETH, "2", { price: 3000 }),
    held(FAKE_USDC, "1000000", { chain: "base", price: null }),
    held(token("MEME", { base: PROXY }, "Meme"), "50", { chain: "base", price: 2 }),
    aave("deposit", WETH, "1", { price: 3000, group_id: "a", receipt: C_ETH }),
    aave("loan", USDC, "500", { price: 1, group_id: "b" }),
    held(C_ETH, "50", { price: 60 }),
  ];
  const provider = evm as PositionProvider;
  const deps = {
    db,
    key: randomBytes(32),
    fetch: replay(wallet(FIRST, rows, 8600)).fetch,
    findProvider: () => provider,
  };
  await db.insert(fxRates).values([
    { date: "2026-01-01", currency: "CNY", perUsd: "7", source: "test" },
    { date: "2026-01-01", currency: "HKD", perUsd: "7.8", source: "test" },
  ]);
  const id = await connectAccount(deps, provider, { name: "钱包" }, single);
  await recomputeAccount(deps, id, { from: "0001-01-01" });
  await reconcile(db, id);

  const holdings = present(await db.transaction((tx) => getHoldings(tx, "USD")), { hidden: false });
  expect(holdings.total.value).toBe("8600");
  expect(holdings.assets.map(({ name, value, note, legs }) => [name, value, note, legs])).toEqual([
    ["ETH", "6000", null, []],
    [
      "Aave V3（Ethereum）",
      "2500",
      null,
      [
        { symbol: "ETH", value: "3000", quantity: "1", price: { value: "3000", currency: "USD" } },
        { symbol: "USDC", value: "-500", quantity: "-500", price: { value: "1", currency: "USD" } },
      ],
    ],
    ["Meme（Base）", "100", null, []],
    ["USD Coin（Base）", "0", { kind: "missing" }, []],
  ]);
  expect((await db.select().from(accounts))[0]!.warnings).toEqual([]);
  // 假的 USDC 是另一个资产，没有价格。
  const priced = new Set((await db.select().from(prices)).map((row) => row.instrumentId));
  const usdc = (await db.select().from(instruments)).filter(({ symbol }) => symbol === "USDC");
  expect(Object.fromEntries(usdc.map((row) => [row.market, priced.has(row.id)]))).toEqual({
    "": true,
    base: false,
  });
});
