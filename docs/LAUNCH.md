# Launch checklist (Elysium)

Stonkwell launches on **Elysium** (chain 99901, gas paid in HYPE). Explorer: https://elysium.kinetiq.xyz/explorer.

## 0. Prerequisite: stock tokens and price feeds

Elysium already has what Stonkwell needs from the chain itself: Uniswap v4 (PoolManager, PositionManager, Permit2) and USDC are live, and their addresses are in `contracts/config/elysium.json`.

What is **not** live yet:
- **Stock price feeds** are the blocker. Stock tokens are live (wrapped xStocks wNVDAx, wSPYx, wQQQx; EQX tokens EQTSLA, EQSPCX, EQANT, all in `config/elysium.json`), but there is no on-chain price for them yet. Kinetiq's HyperCore price precompile is announced; once it ships, a small adapter can expose it as an AggregatorV3 feed.
- **Stock price feeds.** Each Well needs an AggregatorV3-compatible USD feed for its stock (Chainlink, RedStone push, Chronicle and others expose this interface), plus a USDC/USD feed.
- **Liquid hookless stock / USDC pools** on Uniswap v4 for each launch stock. Today stock liquidity sits mostly in thin native-HYPE pools (wSPYx about 56 HYPE, wNVDAx about 36, EQTSLA about 15 on 2026-12-03).

Until those exist, the deploy script refuses a live deploy and the preflight fails with "no stock tokens or price feeds configured yet". That is expected. Nothing below can run before this step is done.

## 1. Fill in `contracts/config/elysium.json`

When stocks and feeds go live:

| Section | What to fill in |
|---|---|
| `priceFeeds.usdcUsdFeed` | The USDC/USD feed address. |
| `priceFeeds.sequencerUptimeFeed` | Leave `null` unless a sequencer-uptime feed is published for Elysium. It can also be set later through the timelock. |
| `priceFeeds.usdcMaxAge`, `equityMaxAge` | Longest accepted price age in seconds (default 93,600 = 26 hours). Match them to the feeds' heartbeats: a 24-hour heartbeat plus 2 hours of slack. |
| `equityTokens` | One entry per stock, keyed by ticker: `{ "name": "...", "address": "0x...", "priceFeed": "0x..." }`. |
| `launch.wells` | The tickers to open as Wells at launch, for example `["TSLA", "NVDA"]`. Pick only stocks whose pool has real liquidity and tracks the feed closely. |
| `launch.creditLines` | Tickers that also get a Credit Line. Each must be in `launch.wells`. |
| `wellPool` | Can wait until $WELL trades (step 8). |

Then refresh the pool data:

```powershell
cd contracts
node scripts\probe-pools.js
```

It finds the hookless stock / USDC pool for each stock (preferring the 0.30% and 1% fee tiers), compares its price with the feed, and writes `config/elysium.pools.json`, which the deploy script uses for each Well's fee tier. The probe's price comparison assumes 18-decimal stock tokens and 8-decimal feeds; check its output by hand if a token or feed differs.

## 2. Before you start

| You need | Notes |
|---|---|
| **$WELL (optional at deploy)** | You can deploy first and plug $WELL in afterwards (step 7), so snipers get no window while the site is not live. Or launch it first and put its address in `launch.env`. Either way it needs 18 decimals and a working `burn(uint256)`. |
| **Admin multisig** | A Safe on Elysium. Controls settings through the 48h timelock. |
| **Guardian multisig** | A *different* Safe, with different signers. Can pause in an emergency. |
| **Keeper wallet** | A normal wallet with a little HYPE for gas. Runs the keeper bot. |
| **Treasury multisig** | Can be your team Safe. Receives the $WELL supply only if the deploy script mints $WELL itself. |
| **Deployer wallet** | A fresh wallet with at least **0.5 HYPE** (the preflight checks this). Controls nothing once the handoff is done, except setting $WELL once if you deploy without it. |
| **Market hours** | Deploy while US markets are open. Stock feeds stop updating when markets close; the deploy still works, but Wells stay closed to deposits until prices update. |

## 3. Fill in your addresses

Copy `launch.env.example` to `launch.env` in the repo root and fill in the four role addresses. Leave `WELL_TOKEN_ADDRESS` empty to deploy before $WELL exists. Optionally set `ELYSIUM_RPC_URL` to a private RPC. `launch.env` is gitignored. **Never put a private key in it.**

## 4. Rehearse (free)

```powershell
.\launch.ps1 -Rehearsal
```

Refreshes pool data, runs the preflight, and does a full deploy on a local copy of Elysium. Nothing is sent.

## 5. Deploy

```powershell
.\launch.ps1
```

It will:
1. Ask for the deployer private key with hidden input. It stays in that PowerShell window only and is cleared when the script ends.
2. Refresh live pool data (`probe-pools.js`) and run the preflight (`preflight.js`). Any `FAIL` stops everything before gas is spent. `warn` lines are informational; for example, a role address that is a plain wallet instead of a Safe, or a stock price that is old because the market is closed.
3. Ask you to type `DEPLOY`, then deploy. If the connection to the RPC drops, it retries up to 3 times with a fresh full deployment. A half-finished attempt holds no funds and the app never lists it.
4. Export the addresses into the website and build it.

The addresses are written to `contracts/deployments/elysium.json`. If it keeps failing on connection errors, try another connection or set `ELYSIUM_RPC_URL` in `launch.env`.

## 6. Publish the site

Commit and push `contracts/deployments/elysium.json` and `app/src/generated/`, then merge to `main`. Netlify rebuilds and the site switches from "not live yet" to live.

In Netlify's environment variables:
- Optionally set `NEXT_PUBLIC_ELYSIUM_RPC_URL` to a private RPC.
- Set `NEXT_PUBLIC_WELL_TRADE_URL` once $WELL trades, to show the "Trade $WELL" button.
- Make sure `NEXT_PUBLIC_ENABLE_LOCAL` is **not** set.

## 7. Hand control to the timelock (admin multisig)

```powershell
node contracts\scripts\timelock-accept.js
```

It prints two Safe transactions and the current status:
- **Step 1, now:** schedule. In the admin Safe: New transaction > Transaction Builder > paste `to` and `data`.
- **Step 2, after 48 hours:** execute. Run the script again; it says `READY` when it's time.

Until step 2 is done, the deployer wallet still owns the oracle, registry and swap adapter. Keep that key safe for those 48 hours.

## 8. Start the keeper

In the `keeper` folder: `.\start.ps1` for a dry run (sends nothing), then `.\start.ps1 -Live`, which asks for the keeper wallet's key with hidden input. Its first live cycle places each Well's price range, so run it before announcing. See [`keeper/README.md`](../keeper/README.md).

Seed each Well with a small deposit before opening it publicly.

## 9. $WELL: plug it in and register its pool

Deployed without a token, the site shows "$WELL launching on Elysium soon" and protocol fees wait in the burn contract. $WELL launches on Montra (montramarkets.xyz), paired with native HYPE. Launch it from a wallet other than the deployer. Montra tokens have the working `burn(uint256)` DrawdownRetire needs.

1. **Set the token** (only if you deployed without it). Run `.\set-token.ps1`. It asks for the token address and the deployer key (hidden), checks the token (18 decimals, working `burn`), and sends one transaction. **It is permanent:** only the deployer wallet can do it, only once, and the address can never change afterwards. Commit `contracts\deployments\elysium.json` afterwards so the records match. This power belongs to the deployer alone and is not part of the timelock handoff, so it can happen before or after step 7.
2. **Check the pool.** `wellPool` in `config/elysium.json` is already set for Montra (HYPE pair, dynamic fee, tickSpacing 200, Montra LaunchHook). Change it only if Montra changes its pool terms.
3. **Register it.** Run `node contracts\scripts\register-well-pool.js`. It checks the pool exists and has liquidity, then prints the transactions: direct transactions from the deployer wallet if the handoff is not executed yet, or a timelock schedule/execute pair for the admin Safe afterwards. A hooked pool gets `setHookAllowed` in the same batch.
4. **Keeper route.** The keeper's default drawdown route is `IN → USDC → HYPE → WELL`, and the deploy already registered the hookless HYPE/USDC pool and allowed the Montra hook. Nothing to change.
5. **Size the runs.** Keep `DrawdownRetire.maxInputPerRun` small relative to the $WELL pool's depth (launch: 250 USDC and 0.5 stock token per run, one run per hour). There is no $WELL price feed, so the run limit is the real bound on price impact.

The keeper starts buying and burning on its next cycle; until the pool is registered its quotes fail and it skips drawdowns.

## Known limits at launch

- **Buy-and-burn starts once the $WELL pool is registered.** Until then, protocol fees collect safely in DrawdownRetire, which has no withdrawal path.
- **No sequencer-uptime feed** for Elysium yet. The guardian should pause during any announced chain incident.
- **No external audit yet.** Caps start small: $25,000 per Well, and each Credit Line takes $10,000 in supply and $5,000 in borrows.
