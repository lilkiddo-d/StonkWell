import { catalog as generated } from "@/generated/catalog";

export type CatalogToken = { name: string; address: string };

/// The generated catalog, widened so the app compiles and renders the same whether it lists stocks or is empty
/// (before stock tokens are live on Elysium).
const raw = generated as unknown as {
  equityTokens?: Record<string, CatalogToken>;
  launchWells?: readonly string[];
  heldValueCapUsdc?: number;
};

export const catalog = {
  equityTokens: raw.equityTokens ?? {},
  launchWells: (raw.launchWells ?? []) as readonly string[],
  heldValueCapUsdc: raw.heldValueCapUsdc,
};

export const capLabel = catalog.heldValueCapUsdc ? `$${catalog.heldValueCapUsdc.toLocaleString()} cap each` : undefined;
