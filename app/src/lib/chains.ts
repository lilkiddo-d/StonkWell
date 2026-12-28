import { defineChain } from "viem";
import { hardhat } from "viem/chains";

export const inkChain = defineChain({
  id: 57073,
  name: "Ink",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: [process.env.NEXT_PUBLIC_INK_RPC_URL || "https://rpc-gel.inkonchain.com"] },
  },
  blockExplorers: {
    default: { name: "Blockscout", url: "https://explorer.inkonchain.com" },
  },
  // Canonical Multicall3 (verified deployed on chain 57073): wagmi batches each useReadContracts into one call.
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

export const localChain = hardhat;

export function explorerAddress(address: string) {
  return `${inkChain.blockExplorers.default.url}/address/${address}`;
}
