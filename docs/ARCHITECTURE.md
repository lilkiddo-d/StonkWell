# Stonkwell architecture

Stonkwell runs managed stock token / USDC liquidity on Uniswap v4 on Elysium, compounds most of the fees for depositors, lets depositors borrow against their positions, and spends the protocol share buying and burning $WELL. This page describes each contract (version 2.0.0), the main flows, and who controls what.

## Contracts

| Contract | What it does | Key design choices |
|---|---|---|
| `Well.sol` | ERC-4626 vault, asset = USDC, one per stock token. Deposits, exits, harvest, keeper rebalance, caps and pause | Standard vault interface, so integrators and the Borrow Desk can price shares with `convertToAssets`. `totalAssets` is priced by the oracle, never pool spot. `_decimalsOffset = 6` blocks share-inflation attacks. Deposits and USDC exits revert if pool spot is more than `maxPoolDeviationBps` (2%, at most 5%) from the oracle. |
| `v4/WellPositionV4.sol` | Holds one Well's concentrated range through the Uniswap v4 PositionManager and Permit2 | Principal is valued at the **oracle-implied** sqrtPrice rather than pool spot, so moving the pool cannot move share value. Hooked pools are rejected. Only the bound Well can change it, and it holds no tokens between calls. |
| `v4/V4SwapAdapter.sol` | Exact-input swaps directly on the PoolManager (`unlock`), up to 3 hops | No external aggregator. Only owner-registered pools are used. Hooked pools only if the owner has allowlisted that exact hook (for a hooked $WELL pool, if that is where $WELL trades). Native HYPE may be an intermediate hop, never the input or output. Default route: direct pool, or two hops through USDC. The calling Well enforces an oracle `minOut` on every swap (`maxSwapLossBps`, 1% default, 3% max). |
| `v4/V4PoolMath.sol` | Reads pool `slot0` through `extsload`; liquidity and amount math | Mirrors v4-core `StateLibrary` (`POOLS_SLOT = 6`). |
| `WellOracle.sol` | Prices stock tokens in USDC from AggregatorV3-compatible feeds (Chainlink, RedStone push, Chronicle and others) | Checks `answer > 0` and freshness (`maxAge`) for both the stock feed and the USDC/USD feed, converts through USDC/USD so a depeg is priced in, treats a stock token's `oraclePaused()` (corporate action in progress, where the token exposes it) as unpriced, and has an optional sequencer-uptime check with a 1-hour grace period. `isFresh` never reverts. |
| `Well.harvest()` | Fee split | 70% stays with depositors, 30% protocol share (configurable, capped in code at 30%) goes to the FeeRouter. No operations cut. |
| `FeeRouter.sol` | Forwards the protocol share | Permissionless `route`/`routeMany` of the full balance to DrawdownRetire. Changing the destination takes a 48-hour public delay on top of the timelock and can be cancelled. |
| `DrawdownRetire.sol` | Buys $WELL with fee tokens and burns it | Swaps and calls `burn` in the same transaction. Per-token run limits, a minimum interval, `minWellOut > 0`, and **no withdrawal path**. If deployed before $WELL exists, the deployer sets the token once with `setWellToken`; until then fees wait in the contract. |
| `WellToken.sol` | $WELL, if the deploy script mints it | Fixed supply (1,000,000,000), burnable, no owner, no mint. Not deployed if an existing $WELL is supplied. |
| `BorrowDesk.sol` | One isolated Credit Line per Well | ERC-4626 lender shares, a kinked rate model, LTV / liquidation threshold / bonus / close factor, a per-Credit-Line concentration cap, bad-debt write-off (reserves absorb it first), reserves sent to the FeeRouter. Borrowing and liquidation need a fresh price; repaying never does. |
| `programs/BasketProgram.sol` | ERC-4626 fund of up to 8 Wells | Launches **closed** (cap 0). Keeper allocates within `maxAllocationBps`. Exits in USDC from the idle balance, or in kind as USDC plus Well shares. |
| `WellRegistry.sol` | On-chain list of Wells, Credit Lines and Programs | Informational, for the app and integrators. |
| `governance/Timelock.sol` | OpenZeppelin `TimelockController`, 48h | Holds admin power over every contract. |

## Flows

**Sinking into a Well:** the user calls `deposit(USDC)`. The Well harvests pending fees first, checks that pool spot is within `maxPoolDeviationBps` of the oracle, and mints shares at the pre-deposit price. Deposits stay idle until the next `rebalance`.

**Rebalance (keeper):** `exitAll`, then an oracle-bounded swap to the target mix, then `enter(tickLower, tickUpper)`. It reverts if the price is stale, the pool has drifted, or the Well is paused.

**Exits:**
- `withdraw`/`redeem` pay USDC. They pull a pro-rata slice of the position and sell stock token within `maxSwapLossBps`, and the exiting holder bears that cost.
- `redeemInKind` pays stock token plus USDC with **no price check**. It works through pauses, market closures and oracle outages.

**Fees:** Uniswap v4 fees are collected at `harvest` (also triggered by every deposit, exit and rebalance). 30% goes to `FeeRouter`, then to `DrawdownRetire`, which swaps to $WELL through the swap adapter and burns it. 70% stays in the Well and raises the share value.

**$WELL route:** $WELL launches on Montra: a Uniswap v4 dynamic-fee pool paired with native HYPE behind Montra's LaunchHook (`wellPool` in `config/elysium.json`). The deploy allows that hook and registers the hookless HYPE/USDC pool, so fees route USDC → HYPE → $WELL; the $WELL pool itself is registered with `scripts/register-well-pool.js` once $WELL exists. Until then, drawdowns revert and fees accumulate in DrawdownRetire.

## Governance matrix

| Action | Who |
|---|---|
| Pause sinking, rebalances and borrowing; lower caps; halt drawdowns | Guardian multisig |
| Unpause; raise caps; change fee share or risk parameters; list pools and hooks; set feeds; change fee destination (plus 48h) | Timelock (48h), proposed by the admin multisig |
| Set $WELL once, if deployed without it | Deployer wallet (`wellTokenSetter`), one time only |
| Rebalance; run drawdowns within limits; allocate Basket capital | Keeper |
| `harvest`, `route`, `retireHeld`, `accrue`, `claimReserves`, `liquidate`, `repay`, `redeemInKind` | Anyone |

## Deployment status

- **Tests:** the unit suite (218 tests) runs on mocks. The Uniswap v4 contracts (`WellPositionV4`, `V4PoolMath`, and the swap path of `V4SwapAdapter`) need a live PoolManager and are not exercised by the unit suite.
- **Elysium:** not deployed. Uniswap v4 and USDC are live; the deploy waits for tokenized stocks and their price feeds (see [`LAUNCH.md`](LAUNCH.md)). It also needs the multisigs and an independent audit, and drawdowns need the $WELL pool registered on the swap adapter.
