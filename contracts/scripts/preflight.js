// Read-only launch checks. Sends nothing and never needs a private key.
// Usage: node scripts/preflight.js
// Env: ADMIN_MULTISIG, GUARDIAN_MULTISIG, KEEPER_ADDRESS, TREASURY_MULTISIG, WELL_TOKEN_ADDRESS (optional),
//      DEPLOYER_ADDRESS (optional, for the gas balance check), ELYSIUM_RPC_URL (optional).
// Exits 1 if any check fails, so a launch script can stop before deploying.
const { ethers } = require("ethers");
const config = require("../config/elysium.json");
const fs = require("fs");
const path = require("path");
const POOLS_FILE = path.join(__dirname, "..", "config", "elysium.pools.json");
const pools = fs.existsSync(POOLS_FILE) ? require(POOLS_FILE) : {};

const RPC = process.env.ELYSIUM_RPC_URL || config.network.rpcUrl;
const MAX_POOL_DEVIATION_BPS = 200; // Well.maxPoolDeviationBps at deployment
const MIN_DEPLOYER_HYPE = ethers.parseEther(process.env.MIN_DEPLOYER_HYPE || "0.5");
const FEED_ABI = ["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"];

let failed = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const warn = (msg) => console.log(`  warn  ${msg}`);
const fail = (msg) => {
  failed++;
  console.log(`  FAIL  ${msg}`);
};

async function withRetry(fn, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC, config.network.chainId, { staticNetwork: true });
  const now = BigInt((await withRetry(() => provider.getBlock("latest"))).timestamp);

  console.log("Network");
  const chainId = await withRetry(() => provider.send("eth_chainId", []));
  if (BigInt(chainId) === BigInt(config.network.chainId)) ok(`chainId ${BigInt(chainId)} (Elysium)`);
  else fail(`chainId ${BigInt(chainId)}, expected ${config.network.chainId}`);

  console.log("Roles");
  const roles = {};
  for (const name of ["ADMIN_MULTISIG", "GUARDIAN_MULTISIG", "KEEPER_ADDRESS", "TREASURY_MULTISIG"]) {
    const v = process.env[name];
    if (!v || !ethers.isAddress(v)) {
      fail(`${name} is not set to an address`);
      continue;
    }
    roles[name] = ethers.getAddress(v);
    const code = await withRetry(() => provider.getCode(v));
    const isContract = code !== "0x";
    const wantsContract = name !== "KEEPER_ADDRESS";
    if (wantsContract && !isContract) warn(`${name} ${roles[name]} is a plain wallet, not a multisig contract`);
    else ok(`${name} ${roles[name]}${isContract ? " (contract)" : ""}`);
  }
  if (roles.ADMIN_MULTISIG && roles.ADMIN_MULTISIG === roles.GUARDIAN_MULTISIG) fail("admin and guardian must be different");

  if (process.env.DEPLOYER_ADDRESS) {
    console.log("Deployer");
    const d = process.env.DEPLOYER_ADDRESS;
    if (!ethers.isAddress(d)) fail("DEPLOYER_ADDRESS is not an address");
    else {
      const bal = await withRetry(() => provider.getBalance(d));
      const msg = `${ethers.getAddress(d)} holds ${ethers.formatEther(bal)} HYPE`;
      if (bal >= MIN_DEPLOYER_HYPE) ok(msg);
      else fail(`${msg}, needs at least ${ethers.formatEther(MIN_DEPLOYER_HYPE)} HYPE for gas`);
      if (Object.values(roles).includes(ethers.getAddress(d))) warn("the deployer is also one of the role addresses");
    }
  }

  console.log("$WELL");
  const w = process.env.WELL_TOKEN_ADDRESS;
  if (!w) ok("no $WELL yet: deploying first; plug it in after the $WELL launch with set-token.ps1");
  else if (!ethers.isAddress(w)) fail("WELL_TOKEN_ADDRESS is not an address");
  else {
    const t = new ethers.Contract(w, ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)", "function burn(uint256)"], provider);
    try {
      const [symbol, decimals, supply] = await withRetry(() => Promise.all([t.symbol(), t.decimals(), t.totalSupply()]));
      if (decimals !== 18n) fail(`${symbol} has ${decimals} decimals, needs 18`);
      else ok(`${symbol} at ${ethers.getAddress(w)}, supply ${ethers.formatEther(supply)}`);
      // A real burn must refuse to burn more than the caller holds; a fallback would accept it.
      const over = await provider.call({ from: ethers.ZeroAddress.replace(/0$/, "1"), to: w, data: t.interface.encodeFunctionData("burn", [10n ** 30n]) }).then(() => true, () => false);
      const zero = await provider.call({ from: ethers.ZeroAddress.replace(/0$/, "1"), to: w, data: t.interface.encodeFunctionData("burn", [0n]) }).then(() => true, () => false);
      if (zero && !over) ok("burn(uint256) works, as DrawdownRetire requires");
      else fail("token has no working burn(uint256); DrawdownRetire cannot retire it");
    } catch (e) {
      fail(`could not read the token at ${w}: ${e.shortMessage || e.message}`);
    }
  }

  console.log("Prices and pools (launch Wells)");
  if (!config.priceFeeds.usdcUsdFeed || config.launch.wells.length === 0) {
    fail("no stock tokens or price feeds configured yet: Elysium does not have them live (fill in config/elysium.json when it does)");
    console.log(`
${failed} check(s) failed. Fix them before deploying.`);
    process.exit(1);
  }
  const usdcFeed = new ethers.Contract(config.priceFeeds.usdcUsdFeed, FEED_ABI, provider);
  const [, usdcAnswer, , usdcUpdated] = await withRetry(() => usdcFeed.latestRoundData());
  const usdcAge = now - usdcUpdated;
  if (usdcAge <= BigInt(config.priceFeeds.usdcMaxAge) && usdcAnswer > 0n) ok(`USDC/USD fresh (${usdcAge}s old)`);
  else fail(`USDC/USD stale or invalid (${usdcAge}s old)`);

  for (const ticker of config.launch.wells) {
    const t = config.equityTokens[ticker];
    const p = pools[ticker];
    const feed = new ethers.Contract(t.priceFeed, FEED_ABI, provider);
    const [, answer, , updated] = await withRetry(() => feed.latestRoundData());
    const age = now - updated;
    const fresh = age <= BigInt(config.priceFeeds.equityMaxAge) && answer > 0n;
    const pool = p && p.pool;
    if (!pool || !pool.liquidity || BigInt(pool.liquidity) === 0n) {
      fail(`${ticker}: no liquid hookless pool in config/elysium.pools.json (run: node scripts/probe-pools.js)`);
      continue;
    }
    // Snapshot from the last probe-pools run (the launch script runs it just before this).
    const dev = Math.abs(Number(pool.offBps ?? NaN));
    const devMsg = Number.isFinite(dev) ? `pool ${dev}bps from the price feed at ${p.updatedAt}` : "pool deviation unknown";
    if (!fresh) warn(`${ticker}: price ${age}s old (market closed?). Deposits stay closed until it updates. ${devMsg}`);
    else if (Number.isFinite(dev) && dev > MAX_POOL_DEVIATION_BPS) fail(`${ticker}: ${devMsg}, over the ${MAX_POOL_DEVIATION_BPS}bps limit`);
    else ok(`${ticker}: price fresh, ${devMsg}, fee ${pool.fee}/${pool.tickSpacing}`);
  }

  console.log(failed ? `\n${failed} check(s) failed. Fix them before deploying.` : "\nAll checks passed.");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("Preflight could not finish:", e.shortMessage || e.message);
  process.exit(1);
});
