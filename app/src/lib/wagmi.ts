import { createConfig, http, injected } from "wagmi";
import { localChain, inkChain } from "./chains";

const includeLocal = process.env.NEXT_PUBLIC_ENABLE_LOCAL === "1";

export const wagmiConfig = includeLocal
  ? createConfig({
      chains: [localChain, inkChain],
      connectors: [injected()],
      transports: { [inkChain.id]: http(), [localChain.id]: http() },
      ssr: true,
    })
  : createConfig({
      chains: [inkChain],
      connectors: [injected()],
      transports: { [inkChain.id]: http() },
      ssr: true,
    });

export const defaultChainId = includeLocal ? localChain.id : inkChain.id;
