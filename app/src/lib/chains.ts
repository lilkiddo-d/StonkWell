import { defineChain } from "viem";
import { hardhat } from "viem/chains";

export const elysiumChain = defineChain({
  id: 99901,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: {
    default: { http: [process.env.NEXT_PUBLIC_ELYSIUM_RPC_URL || "https://rpc.elysium.kinetiq.xyz"] },
  },
  blockExplorers: {
    default: { name: "Elysium Explorer", url: "https://elysium.kinetiq.xyz/explorer" },
  },
  // Canonical Multicall3 (verified deployed on chain 99901): wagmi batches each useReadContracts into one call.
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

export const localChain = hardhat;

export function explorerAddress(address: string) {
  return `${elysiumChain.blockExplorers.default.url}/address/${address}`;
}
