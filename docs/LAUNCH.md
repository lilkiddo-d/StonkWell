# Launch day

These steps are for Ink (chain ID 57073).

**Blocker:** Ink had no Equity Token / USDG Uniswap v4 pool for NVDA, SPY or QQQ in the standard fee tiers when checked on 2026-12-28. The preflight stops the launch until each launch Well has a pool with liquidity near the Chainlink price. `.\launch.ps1 -AllowNoPools` deploys anyway; the Wells then reject deposits until a pool exists.

## Before you start

| You need | Notes |
|---|---|
| **$WELL (optional at deploy)** | Deploy first and launch $WELL afterwards (step 7), so snipers get no window while the site is not live. Or launch it first and put its address in `launch.env`. Either way it needs 18 decimals and a working `burn()`. |
| **Admin multisig** | A Safe (safe.global) **created on Ink**. A Safe from another chain does not exist here, and the preflight rejects it. The deployer wallet is also accepted, but then one key controls everything. Controls settings through the 48h timelock. |
| **Guardian multisig** | A *different* Safe, with different signers. Can pause in an emergency. |
| **Keeper wallet** | A normal wallet with a little ETH for gas. Runs the keeper bot. |
| **Treasury multisig** | Can be your team Safe, if it exists on Ink. |
| **Deployer wallet** | A fresh wallet with **0.01 ETH** on Ink. Controls nothing once the handoff is done. |
| **Market hours** | Deploy while US markets are open. Chainlink stock prices stop updating when markets close; the deploy still works, but Wells stay closed to deposits until prices update. |

## 1. Fill in your addresses

Copy `launch.env.example` to `launch.env` in the repo root and fill in the four role addresses. Leave `WELL_TOKEN_ADDRESS` empty to deploy before $WELL exists. `launch.env` is gitignored. **Never put a private key in it.**

## 2. Rehearse (optional, free)

```powershell
.\launch.ps1 -Rehearsal
```

Runs every check and a full deploy on a local copy of the chain. Nothing is sent.

## 3. Deploy

```powershell
.\launch.ps1
```

It will:
1. Ask for the deployer private key with hidden input. It stays in that PowerShell window only and is cleared when the script ends.
2. Refresh live pool data and run the preflight. Any `FAIL` stops everything before gas is spent. `warn` lines are informational; for example, a guardian that is a plain wallet instead of a Safe.
3. Ask you to type `DEPLOY`, then deploy. If the connection to the Ink RPC drops (it happens on this PC), it retries up to 3 times with a fresh full deployment. A half-finished attempt holds no funds and the app never lists it.
4. Export the addresses into the website and build it.

If it keeps failing on connection errors, try another internet connection, or set `INK_RPC_URL` in `launch.env` to a private RPC.

## 4. Publish the site

Commit and push `contracts/deployments/ink.json` and `app/src/generated/`, then merge to `main`. Netlify rebuilds and the site switches from "not live yet" to live.

In Netlify's environment variables:
- The "Trade $WELL on Uniswap" button links to your token's Uniswap page automatically. Nothing to set.
- Make sure `NEXT_PUBLIC_ENABLE_LOCAL` is **not** set.

## 5. Hand control to the timelock (admin multisig)

```powershell
node contracts\scripts\timelock-accept.js
```

It prints two Safe transactions and the current status:
- **Step 1, now:** schedule. In the admin Safe: New transaction > Transaction Builder > paste `to` and `data`.
- **Step 2, after 48 hours:** execute. Run the script again; it says `READY` when it's time.

Until step 2 is done, the deployer wallet still owns the oracle, registry and swap adapter. Keep that key safe for those 48 hours, then it controls nothing.

## 6. Start the keeper

In the `keeper` folder: `.\start.ps1` for a dry run (sends nothing), then `.\start.ps1 -Live`, which asks for the keeper
wallet's key with hidden input. Its first live cycle places each Well's price range, so run it before announcing.

## 7. Launch $WELL and plug it in

Deployed without a token, the site shows "$WELL launching soon" and protocol fees wait in the burn contract. When you are ready:

1. Launch $WELL and copy its address.
2. Run `.\set-token.ps1`. It asks for the token address and the deployer key (hidden), checks the token, and sends one transaction. **It is permanent:** only the deployer wallet can do it, only once, and the address can never change afterwards.
3. The site picks $WELL up from the contract within about 20 seconds; the keeper does on its next cycle. Commit `contracts\deployments\ink.json` so the records match.

Do this before the 48h timelock handoff completes or after, it doesn't matter: this power belongs to the deployer wallet alone and is not part of the handoff. Keep that key safe until $WELL is set.

## Known limits at launch

- **Buy-and-burn of $WELL starts once a $WELL/ETH pool exists.** Its fee and tick spacing must match `wellPool` in `contracts/config/ink.json`, and the ETH/USDG pool it routes through needs real liquidity; on 2026-12-28 that pool was nearly empty. Until then, protocol fees collect safely in the DrawdownRetire contract (which has no withdrawal path). Then run `node contracts\scripts\register-well-pool.js`: it checks the pool is live and prints the one transaction that registers it (from the deployer wallet before the 48h handoff, from the admin Safe after). The keeper then starts buying and burning on its next cycle.
- **No external audit yet.** Caps start small: $25,000 per Well, and the SPY Credit Line takes $10,000 in supply and $5,000 in borrows.
