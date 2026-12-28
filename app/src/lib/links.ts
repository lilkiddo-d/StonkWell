// $WELL trades on Uniswap on Ink. NEXT_PUBLIC_WELL_TRADE_URL overrides.
export const tradeUrl = (token?: string) =>
  process.env.NEXT_PUBLIC_WELL_TRADE_URL || `https://app.uniswap.org/explore/tokens/ink${token ? `/${token}` : ""}`;
