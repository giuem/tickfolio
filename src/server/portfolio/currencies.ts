/** 录入投入时可以选的货币，都有历史汇率。 */
export const CONTRIBUTION_CURRENCIES = ["CNY", "USD", "HKD", "USDT"] as const;
export type ContributionCurrency = (typeof CONTRIBUTION_CURRENCIES)[number];
