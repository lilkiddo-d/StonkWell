// Registers the $WELL pool on the swap adapter once $WELL trades on Uniswap v4 on Elysium, which is what lets
// DrawdownRetire buy and burn $WELL. The pool is described in config/elysium.json under wellPool (paired with
// USDC or native HYPE, fee, tick spacing, optional hook). Checks the pool is live first. Read-only; sends nothing.
// Before the timelock owns the adapter it prints direct transactions for the deployer; after, the admin
// multisig's schedule/execute pair. Usage: node scripts/register-well-pool.js [deployments/elysium.json]
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const config = require("../config/elysium.json");

const RPC = process.env.ELYSIUM_RPC_URL || config.network.rpcUrl;
const POOLS_SLOT = 6n;
const ADAPTER_ABI = [
  "function setPool((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key)",
  "function setHookAllowed(address hook, bool allowed)",
  "function poolFor(address a, address b) view returns ((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key, bool exists)",
  "function hookAllowed(address) view returns (bool)",
  "function owner() view returns (address)",
];
const TIMELOCK_ABI = [
  "function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function executeBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt)",
  "function getMinDelay() view returns (uint256)",
];

/// The $WELL pool key from config, or null if it is not filled in yet.
function wellPoolKey(d, wp = config.wellPool) {
  if (!wp || !wp.pairedWith || wp.fee == null || wp.tickSpacing == null) return null;
  const pair = String(wp.pairedWith).toUpperCase();
  const other = pair === "USDC" ? d.usdc : pair === "HYPE" || pair === "NATIVE" ? ethers.ZeroAddress : null;
  if (other === null) throw new Error(`wellPool.pairedWith must be "USDC" or "HYPE", got ${wp.pairedWith}`);
  const [currency0, currency1] = BigInt(other) < BigInt(d.wellToken) ? [other, d.wellToken] : [d.wellToken, other];
  return { currency0, currency1, fee: wp.fee, tickSpacing: wp.tickSpacing, hooks: wp.hook || ethers.ZeroAddress };
}

/// Inspects the pool and adapter for deployment `d` and builds the registration transaction(s).
/// Returns { status, ... } where status is one of: not-configured, not-initialized, no-liquidity, registered,
/// direct (deployer still owns the adapter) or timelock.
async function plan(provider, d, wp) {
  if (!d.wellToken) return { status: "no-well-token" };
  const key = wellPoolKey(d, wp);
  if (!key) return { status: "not-configured" };
  const adapter = new ethers.Contract(d.swapAdapter, ADAPTER_ABI, provider);
  const pm = new ethers.Contract(config.uniswap.poolManager, ["function extsload(bytes32) view returns (bytes32)"], provider);
  const id = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "address", "uint24", "int24", "address"], [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
  const slot = ethers.keccak256(ethers.concat([id, ethers.toBeHex(POOLS_SLOT, 32)]));
  const sqrtP = BigInt(await pm.extsload(slot)) & ((1n << 160n) - 1n);
  const liquidity = BigInt(await pm.extsload(ethers.toBeHex(BigInt(slot) + 3n, 32))) & ((1n << 128n) - 1n);
  const base = { id, key, liquidity };
  if (sqrtP === 0n) return { status: "not-initialized", ...base };
  if (liquidity === 0n) return { status: "no-liquidity", ...base };
  const other = key.currency0.toLowerCase() === d.wellToken.toLowerCase() ? key.currency1 : key.currency0;
  const [, exists] = await adapter.poolFor(other, d.wellToken);
  if (exists) return { status: "registered", ...base };

  // A hooked pool needs its hook allowed on the adapter first; both calls go out together.
  const payloads = [];
  if (key.hooks !== ethers.ZeroAddress && !(await adapter.hookAllowed(key.hooks))) {
    payloads.push(adapter.interface.encodeFunctionData("setHookAllowed", [key.hooks, true]));
  }
  payloads.push(adapter.interface.encodeFunctionData("setPool", [key]));
  const owner = await adapter.owner();
  if (owner.toLowerCase() !== d.timelock.toLowerCase()) {
    return { status: "direct", owner, txs: payloads.map((data) => ({ to: d.swapAdapter, value: "0", data })), ...base };
  }
  const timelock = new ethers.Contract(d.timelock, TIMELOCK_ABI, provider);
  const delay = await timelock.getMinDelay();
  const targets = payloads.map(() => d.swapAdapter), values = payloads.map(() => 0n), predecessor = ethers.ZeroHash, salt = ethers.id("stonkwell-register-well-pool");
  const tl = new ethers.Interface(TIMELOCK_ABI);
  return {
    status: "timelock",
    delay,
    schedule: { to: d.timelock, value: "0", data: tl.encodeFunctionData("scheduleBatch", [targets, values, payloads, predecessor, salt, delay]) },
    execute: { to: d.timelock, value: "0", data: tl.encodeFunctionData("executeBatch", [targets, values, payloads, predecessor, salt]) },
    ...base,
  };
}

async function main() {
  const file = path.resolve(process.argv[2] || path.join(__dirname, "..", "deployments", "elysium.json"));
  if (!fs.existsSync(file)) throw new Error(`No deployment file at ${file}. Deploy first.`);
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  const provider = new ethers.JsonRpcProvider(RPC, config.network.chainId, { staticNetwork: true });
  const p = await plan(provider, d);
  switch (p.status) {
    case "no-well-token":
      throw new Error("$WELL is not set on this deployment yet. Run set-token.ps1 first.");
    case "not-configured":
      throw new Error("Fill in wellPool (pairedWith, fee, tickSpacing, hook) in config/elysium.json first.");
    case "not-initialized":
      throw new Error(`The $WELL pool ${p.id} does not exist yet. Run this again once $WELL trades.`);
    case "no-liquidity":
      throw new Error(`The $WELL pool ${p.id} exists but has no liquidity yet.`);
  }
  console.log(`$WELL ${d.wellToken}\npool ${p.id}, liquidity ${p.liquidity}`);
  if (p.status === "registered") return console.log("Already registered on the adapter. Nothing to do.");
  if (p.status === "direct") {
    console.log(`\nThe adapter is still owned by ${p.owner} (handoff not executed yet). Send these from that wallet, in order:`);
    return console.log(JSON.stringify(p.txs, null, 2));
  }
  console.log("\nStep 1, schedule (admin multisig, now). In Safe: New transaction > Transaction Builder > custom data:");
  console.log(JSON.stringify(p.schedule, null, 2));
  console.log(`\nStep 2, execute (admin multisig, after ${Number(p.delay) / 3600}h):`);
  console.log(JSON.stringify(p.execute, null, 2));
}

module.exports = { plan, wellPoolKey };

if (require.main === module) {
  main().catch((e) => {
    console.error(e.shortMessage || e.message);
    process.exit(1);
  });
}
