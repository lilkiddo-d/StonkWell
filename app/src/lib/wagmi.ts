import { createConfig, http, injected } from "wagmi";
import { localChain, elysiumChain } from "./chains";

const includeLocal = process.env.NEXT_PUBLIC_ENABLE_LOCAL === "1";

export const wagmiConfig = includeLocal
  ? createConfig({
      chains: [localChain, elysiumChain],
      connectors: [injected()],
      transports: { [elysiumChain.id]: http(), [localChain.id]: http() },
      ssr: true,
    })
  : createConfig({
      chains: [elysiumChain],
      connectors: [injected()],
      transports: { [elysiumChain.id]: http() },
      ssr: true,
    });

export const defaultChainId = includeLocal ? localChain.id : elysiumChain.id;
