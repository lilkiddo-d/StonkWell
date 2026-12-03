// Where $WELL trades is set at launch through NEXT_PUBLIC_WELL_TRADE_URL. Until then there is no trade link.
export const tradeUrl: string | undefined = process.env.NEXT_PUBLIC_WELL_TRADE_URL || undefined;
