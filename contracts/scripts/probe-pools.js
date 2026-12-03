// Reads live Elysium state to find hookless stock token / USDC v4 pools and check their price feeds.
// Usage: node scripts/probe-pools.js
const { ethers } = require("ethers");
const config = require("../config/elysium.json");

const RPC = process.env.ELYSIUM_RPC_URL || config.network.rpcUrl;
const POOLS_SLOT = 6n;
const FEE_TIERS = [
  [3000, 60],
  [10000, 200],
  [500, 10],
  [100, 1],
];

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC, config.network.chainId);
  const pm = new ethers.Contract(
    config.uniswap.poolManager,
    ["function extsload(bytes32) view returns (bytes32)"],
    provider
  );
  const posm = new ethers.Contract(
    config.uniswap.positionManager,
    ["function poolManager() view returns (address)", "function nextTokenId() view returns (uint256)"],
    provider
  );
  console.log("chainId", (await provider.getNetwork()).chainId);
  console.log("positionManager.poolManager()", await posm.poolManager(), "nextTokenId", await posm.nextTokenId());

  const usdc = config.tokens.usdc.address;
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const results = {};

  const tokens = Object.entries(config.equityTokens).filter(([t, v]) => !t.startsWith("_") && v.address && v.priceFeed);
  if (!tokens.length) {
    console.log("No stock tokens with price feeds in config/elysium.json yet. Nothing to probe.");
    return;
  }
  for (const [ticker, t] of tokens) {
    const feed = new ethers.Contract(
      t.priceFeed,
      ["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function description() view returns (string)"],
      provider
    );
    const [, answer, , updatedAt] = await feed.latestRoundData();
    const oraclePrice = Number(answer) / 1e8;
    const [c0, c1] = BigInt(t.address) < BigInt(usdc) ? [t.address, usdc] : [usdc, t.address];
    const equityIsToken0 = c0.toLowerCase() === t.address.toLowerCase();

    let best = null;
    for (const [fee, spacing] of FEE_TIERS) {
      const key = coder.encode(
        ["address", "address", "uint24", "int24", "address"],
        [c0, c1, fee, spacing, ethers.ZeroAddress]
      );
      const id = ethers.keccak256(key);
      const slot = ethers.keccak256(ethers.concat([id, ethers.toBeHex(POOLS_SLOT, 32)]));
      const data = BigInt(await pm.extsload(slot));
      const sqrtP = data & ((1n << 160n) - 1n);
      if (sqrtP === 0n) continue;
      const liqSlot = ethers.toBeHex(BigInt(slot) + 3n, 32);
      const liquidity = BigInt(await pm.extsload(liqSlot)) & ((1n << 128n) - 1n);
      const raw = Number(sqrtP) / 2 ** 96;
      const price1per0 = raw * raw;
      const usdcPerEquity = equityIsToken0 ? (price1per0 * 1e18) / 1e6 : 1e18 / 1e6 / price1per0;
      const offBps = Math.round(((usdcPerEquity - oraclePrice) / oraclePrice) * 10_000);
      const entry = { fee, tickSpacing: spacing, poolId: id, spotUsdc: +usdcPerEquity.toFixed(4), offBps, liquidity: liquidity.toString() };
      // Wells are liquidity providers: prefer the 0.30% and 1% tiers, where fees pay for the price risk. The
      // 0.05% and 0.01% tiers are only a fallback when neither of those has liquidity.
      const lpTier = fee >= 3000;
      const bestLp = best && best.fee >= 3000;
      if (liquidity === 0n) continue;
      if (!best || (lpTier && !bestLp) || (lpTier === bestLp && liquidity > BigInt(best.liquidity))) best = entry;
    }
    results[ticker] = { oracleUsd: oraclePrice, updatedAt: new Date(Number(updatedAt) * 1000).toISOString(), pool: best };
    console.log(ticker.padEnd(6), "oracle", oraclePrice.toFixed(2), "pool", best ? `${best.fee}/${best.tickSpacing} spot ${best.spotUsdc} off ${best.offBps}bps L=${best.liquidity}` : "none");
  }
  require("fs").writeFileSync(require("path").join(__dirname, "../config/elysium.pools.json"), JSON.stringify(results, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
