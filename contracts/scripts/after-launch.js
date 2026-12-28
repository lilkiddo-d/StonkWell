// Sends the post-launch transactions from a plain wallet; after-launch.ps1 asks for the key.
//   pause      guardian: pauses every Well, Credit Line and the Basket Program
//   schedule   admin: schedules the timelock's ownership handoff
//   execute    admin: finishes it once the delay has passed
// Usage: node scripts/after-launch.js <step> [deployments/ink.json]. Env: SIGNER_PRIVATE_KEY, INK_RPC_URL (optional).
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const config = require("../config/ink.json");
const { handoff } = require("./timelock-accept.js");

const RPC = process.env.INK_RPC_URL || config.network.rpcUrl;
const PAUSE = new ethers.Interface(["function pause()", "function paused() view returns (bool)"]);

async function plan(step, provider, d) {
  if (step === "pause") {
    const targets = [
      ...Object.entries(d.wells).map(([t, w]) => [`${t} Well`, w.well]),
      ...Object.entries(d.creditLines).map(([t, a]) => [`${t} Credit Line`, a]),
      ["Basket Program", d.basketProgram],
    ];
    const txs = [];
    for (const [label, to] of targets) {
      if (await new ethers.Contract(to, PAUSE, provider).paused()) console.log(`  ${label} is already paused`);
      else txs.push({ label: `Pause ${label}`, to, data: PAUSE.encodeFunctionData("pause") });
    }
    return { role: "guardian", txs };
  }
  const h = await handoff(provider, d);
  if (h.status === "done") return { role: "admin", txs: [] };
  if (step === "schedule") {
    if (h.status !== "unscheduled") throw new Error(`Already scheduled. It can be executed after ${new Date(h.readyAt * 1000).toLocaleString()}.`);
    return { role: "admin", txs: [{ label: "Schedule the ownership handoff", ...h.schedule }] };
  }
  if (h.status === "unscheduled") throw new Error("Nothing is scheduled yet. Run the schedule step first.");
  if (h.status !== "ready") throw new Error(`Too early. It can be executed after ${new Date(h.readyAt * 1000).toLocaleString()}.`);
  return { role: "admin", txs: [{ label: "Complete the ownership handoff", ...h.execute }] };
}

async function main() {
  const step = process.argv[2];
  if (!["pause", "schedule", "execute"].includes(step)) throw new Error("Step must be pause, schedule or execute.");
  const file = path.resolve(process.argv[3] || path.join(__dirname, "..", "deployments", "ink.json"));
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  const provider = new ethers.JsonRpcProvider(RPC, d.chainId, { staticNetwork: true });
  if (BigInt(await provider.send("eth_chainId", [])) !== BigInt(d.chainId)) throw new Error("The RPC is on a different chain from the deployment.");
  const key = (process.env.SIGNER_PRIVATE_KEY || "").trim();
  let wallet;
  try {
    wallet = new ethers.Wallet(key.startsWith("0x") ? key : `0x${key}`, provider);
  } catch {
    throw new Error("That isn't a valid private key.");
  }

  const { role, txs } = await plan(step, provider, d);
  if (!txs.length) return console.log("Nothing to do: already complete.");
  if (wallet.address.toLowerCase() !== d.roles[role].toLowerCase()) {
    throw new Error(`This step needs the ${role} wallet ${d.roles[role]}, but that key is for ${wallet.address}. Nothing was sent.`);
  }
  if ((await provider.getBalance(wallet.address)) === 0n) throw new Error(`${wallet.address} has no ETH for gas. Nothing was sent.`);
  for (const { to, data } of txs) await provider.call({ from: wallet.address, to, data });
  let nonce = await provider.getTransactionCount(wallet.address, "pending");
  for (const { label, to, data } of txs) {
    const receipt = await (await wallet.sendTransaction({ to, data, nonce: nonce++ })).wait();
    console.log(`  ${label}: done (${receipt.hash})`);
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exit(1);
});
