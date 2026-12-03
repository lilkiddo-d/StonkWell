# Stonkwell: internal review (contracts 2.0.0)

Audit brief and internal review of the 2.0.0 contracts, for security firms and contest platforms. All statements are from the code in this repository; the audit commit hash is provided at kickoff. File paths are relative to the repository root. Stonkwell is not deployed yet.

---

## 1. Summary

Stonkwell is a managed-liquidity protocol for tokenized stocks on **Elysium (chainId 99901)**. Users deposit USDC into a **Well**, an ERC-4626 vault, one per stock token. A keeper places the Well's balances in a single concentrated range in that token's hookless stock token / USDC Uniswap v4 pool. The Well values everything at the oracle price, never the pool spot price. When fees are harvested, up to 30% (`protocolShareBps`, capped in code) goes to a `FeeRouter`, which forwards all of it to `DrawdownRetire`; that contract swaps it into $WELL and burns it. The rest stays in the Well. Holders exit either in USDC, with the exiter paying their own swap loss, or **in kind** (pro-rata stock token + USDC, with no price check). `BorrowDesk` is an isolated ERC-4626 lending market per Well: lenders supply USDC, and borrowers pledge Well shares as collateral. `BasketProgram` is an ERC-4626 fund-of-Wells that ships closed. Admin power sits behind a 48-hour OpenZeppelin `TimelockController`; a separate guardian can only pause or tighten limits.

**External dependencies**

| Dependency | Address on Elysium | Used by | Trust placed in it |
|---|---|---|---|
| Uniswap v4 `PoolManager` | `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1` | `V4SwapAdapter` (unlock/swap/sync/settle/take), `WellPositionV4` (slot0 via `extsload`, slot index 6) | Correct accounting; `POOLS_SLOT = 6` must match the deployed build |
| Uniswap v4 `PositionManager` | `0x1d1C51b9d07fD27d36412A2b66CC23D19Eb3E518` | `WellPositionV4` (`modifyLiquidities`, `nextTokenId`, `getPositionLiquidity`) | Liveness is required for in-kind exits (I-3) |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `WellPositionV4` constructor grants max allowance to PositionManager | Canonical Permit2 |
| USDC | `0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65` (6 dec) | Asset of Well, BorrowDesk, BasketProgram | Standard ERC-20 |
| Stock token price feeds (AggregatorV3-compatible USD feeds) | Not published on Elysium yet; per token in `contracts/config/elysium.json` | `WellOracle` | Freshness, `answer > 0` |
| USDC/USD feed | Not published yet (`priceFeeds.usdcUsdFeed`) | `WellOracle` (immutable) | Every stock price is divided by it |
| L2 sequencer-uptime feed | None (`sequencerUptimeFeed: null`) | `WellOracle` (optional, owner-settable, 1h grace) | Disabled until set |
| Stock tokens | Live: wrapped xStocks (18 decimals) and EQX tokens (8 decimals), see `config/elysium.json` | Wells | May expose `oraclePaused()` during corporate actions; `WellOracle` treats `true` as unpriced |
| $WELL | Launches on Montra (HYPE-paired, Montra LaunchHook; buy-and-burn route covered by `test/fork/MontraRoute.fork.test.js`). Passed to the deploy script as `WELL_TOKEN_ADDRESS`, or set once afterwards with `DrawdownRetire.setWellToken` (`scripts/set-well-token.js`). Its pool is registered with `scripts/register-well-pool.js` | `DrawdownRetire` (`balanceOf`, `burn`) | If a third-party token is used, it is out of scope. `WellToken.sol` is used only if no token is supplied |

Toolchain: Solidity 0.8.26, `viaIR`, optimizer 200 runs, `evmVersion: cancun`. OpenZeppelin Contracts 5.1.0. `@uniswap/v4-core` 1.0.2, MIT-licensed files only (types, `TickMath`, `SqrtPriceMath`, interfaces).

---

## 2. Scope

nSLOC = non-blank, non-comment lines, counted over `contracts/src`.

### In scope

| File | nSLOC | Purpose |
|---|---:|---|
| `contracts/src/Well.sol` | 309 | ERC-4626 vault per stock token. Oracle-priced `totalAssets`, deposit cap, pause, harvest (fee split), pool-deviation check, USDC exits with exiter-borne swap loss, `redeemInKind`, keeper `rebalance` |
| `contracts/src/BorrowDesk.sol` | 344 | Isolated Credit Line. ERC-4626 lender shares; Well-share collateral; kinked rate model; LTV, liquidation, close factor, bonus; concentration cap; bad-debt write-off (reserves first); `claimReserves` to FeeRouter |
| `contracts/src/v4/WellPositionV4.sol` | 180 | Holds one Well's v4 range through PositionManager and Permit2. Principal valued at the oracle-implied sqrtPrice; rejects hooked pools; Well-only mutators; holds no tokens between calls |
| `contracts/src/programs/BasketProgram.sol` | 164 | ERC-4626 over up to 8 Wells; keeper allocate/deallocate within `maxAllocationBps`; USDC exits from idle balance only; `redeemInKind` returns USDC + Well shares |
| `contracts/src/v4/V4SwapAdapter.sol` | 117 | Exact-input swaps via `PoolManager.unlock` through owner-registered pools only; up to 3 hops; default route direct or via hub (USDC); hooks only when owner-allowlisted; native HYPE only as an intermediate hop |
| `contracts/src/DrawdownRetire.sol` | 117 | Keeper swaps fee tokens to $WELL (per-token per-run cap, min interval, `minWellOut > 0`) and burns all $WELL held; no withdrawal path. $WELL is fixed at deployment or set exactly once by `wellTokenSetter` (the deployer); until set, `drawdown` reverts `WellTokenUnset` |
| `contracts/src/WellOracle.sol` | 96 | AggregatorV3 reader: staleness, positivity, USDC/USD conversion, `oraclePaused()` corporate-action gate, optional sequencer check; `isFresh` never reverts |
| `contracts/src/FeeRouter.sol` | 62 | Permissionless `route`/`routeMany` of the full balance to DrawdownRetire; destination change needs propose, then 48h, then execute |
| `contracts/src/v4/V4PoolMath.sol` | 59 | slot0 via `extsload`; `sqrtPriceFromAmounts`; `amountsForLiquidity`; `liquidityForAmounts` |
| `contracts/src/WellRegistry.sol` | 38 | Owner-maintained list of Wells, Credit Lines and Programs (informational only) |
| `contracts/src/v4/IV4Periphery.sol` | 17 | Minimal PositionManager/Permit2 interfaces and the `V4Actions` constants (action codes must match v4-periphery) |
| `contracts/src/WellToken.sol` | 8 | Fixed-supply `ERC20Burnable`. Deployed only if `WELL_TOKEN_ADDRESS` is not set and the deploy is not waiting for an external token |
| `contracts/src/governance/Timelock.sol` | 2 | Imports OZ `TimelockController` so Hardhat compiles it (unmodified OZ) |
| **Total** | **1,513** | |

Interfaces without logic, listed for reference: `interfaces/ISwapAdapter.sol`, `IWellOracle.sol`, `IWellPosition.sol`, `AggregatorV3Interface.sol`. Their NatSpec states behavioural expectations that implementations must meet (for example "callers must enforce their own minimum output").

### Out of scope

- `contracts/src/mocks/` (test doubles), `contracts/test/`
- `contracts/scripts/`. Review of the deployment ordering in section 7 is welcome.
- `app/` (Next.js front end), `keeper/` (off-chain keeper bot)
- Third-party contracts: Uniswap v4, Permit2, price feeds, USDC, stock tokens, and any external $WELL token or hook. If $WELL ends up in a hooked pool, the **interaction** with that hook through `V4SwapAdapter` is in scope.

---

## 3. Roles and trust assumptions

### Role holders (live deploy, `contracts/scripts/deploy.js`)

| Role | Holder | Notes |
|---|---|---|
| Timelock | OZ `TimelockController`, `minDelay = 172800` (48h), proposers = executors = `[ADMIN_MULTISIG]`, admin = `address(0)` (self-administered) | Proposers also get the canceller role (OZ default). Changing the delay requires a timelocked call to itself |
| `DEFAULT_ADMIN_ROLE` / `owner` | The timelock, on every contract (after the handover in section 7) | |
| `GUARDIAN_ROLE` | `GUARDIAN_MULTISIG`. The deploy script requires it to differ from the admin; `Well`, `BorrowDesk` and `BasketProgram` constructors enforce `guardian != admin`; `DrawdownRetire` does not | The admin can later grant or revoke `GUARDIAN_ROLE` or `KEEPER_ROLE`, timelocked |
| `KEEPER_ROLE` | `KEEPER_ADDRESS` (hot wallet) on `Well`, `DrawdownRetire`, `BasketProgram` | BorrowDesk has no keeper |
| Treasury | `TREASURY_MULTISIG` | Receives the full `WellToken` supply only when the script mints $WELL. **No on-chain role** |
| Deployer | `DEPLOYER_PRIVATE_KEY` wallet | Temporary. Keeps ownership of `WellOracle`, `WellRegistry` and `V4SwapAdapter` until the timelock calls `acceptOwnership()` (Ownable2Step). Is `wellTokenSetter` if deployed without $WELL |

### Per-contract permissions

| Contract | Timelock (admin/owner): 48h | Guardian: instant | Keeper: instant | Anyone |
|---|---|---|---|---|
| **Well** | `unpause`; `setHeldValueCap` (unbounded); `setProtocolShareBps` (≤ 3000, harvests first); `setRiskLimits` (pool deviation 1–500 bps, swap loss 1–300 bps); grant/revoke roles | `pause` (blocks `deposit`, `mint`, `rebalance` only); `lowerHeldValueCap` (≤ current) | `rebalance(tickLower, tickUpper, sellUsdc, swapAmount, route)`: any valid tick range; swap bounded by oracle `minOut` | `deposit`, `mint`, `withdraw`, `redeem`, `redeemInKind`, `harvest` |
| **BorrowDesk** | `unpause`; `setRiskParams` (bounds in `_setRisk`); `setRateModel` (only kink bounded, rates unbounded); `setCaps` (up or down); grant/revoke roles | `pause` (blocks `deposit`, `mint`, `pledge`, `borrow`); `lowerCaps` | — | lender `withdraw`/`redeem`, `release`, `repay` (anyone's debt), `liquidate`, `accrue`, `claimReserves` |
| **DrawdownRetire** | `setInputLimit` (unbounded); `setMinInterval` (unbounded, can be 0); `resume`; grant/revoke roles. **Not timelocked:** `setWellToken`, callable only by the immutable `wellTokenSetter`, only while $WELL is unset | `halt` | `drawdown(tokenIn, amountIn, minWellOut, route)`: `amountIn ≤ maxInputPerRun[tokenIn]`, `minWellOut > 0`, `tokenIn != $WELL`, spacing ≥ `minInterval` | `retireHeld` |
| **FeeRouter** (Ownable2Step; owner = timelock from the constructor) | `proposeDestination` → wait `CHANGE_DELAY` (48h) → `executeDestination`; `cancelDestination`. Effective delay is 96h+ | — | — | `route`, `routeMany` |
| **WellOracle** (Ownable2Step) | `setFeed(token, aggregator, maxAge)` (any `maxAge > 0`); `setSequencerFeed` (zero disables). `usdcFeed` and `usdcMaxAge` are immutable | — | — | views |
| **V4SwapAdapter** (Ownable2Step) | `setPool(key)` (`c0 < c1`; hook zero or allowlisted; native HYPE allowed as `currency0`; overwrites the existing pair); `setHookAllowed(hook, bool)` | — | — | `swap` (anyone may swap through registered pools) |
| **BasketProgram** | `listWell` (≤ 8, same asset); `delistWell` (only if none held); `setHeldValueCap`; `setMaxAllocationBps` (1–10000); `unpause`; grant/revoke roles | `pause` (blocks `deposit`, `mint`, `allocate`); `lowerHeldValueCap` | `allocate` (listed Wells, ceiling checked after deposit); `deallocate` | `deposit`/`mint` (cap starts at 0), `withdraw`/`redeem` (idle USDC only), `redeemInKind` |
| **WellRegistry** (Ownable2Step) | `list`, `delist` | — | — | `entries()` |
| **WellPositionV4** | No admin. `bind(well)` once, by the deployer | — | — | views. All mutators are `onlyWell` |

### Trust assumptions

- **No role can withdraw user assets.** No contract has a sweep, rescue or arbitrary-call function. Please check this claim.
- The timelock can still hurt users within its bounds, with 48h notice: repoint an oracle feed to a malicious aggregator; register a bad pool or allow a bad hook on the adapter; raise `maxSwapLossBps` to 3%; set an extreme rate model or caps; grant `KEEPER_ROLE` to an attacker. Users are expected to exit (in kind) during the delay.
- A compromised keeper can churn `rebalance` (losing up to `maxSwapLossBps` of the swapped amount each time), place the range away from the market, choose a poor `minWellOut` on drawdowns (bounded by `maxInputPerRun` per `minInterval`), and move BasketProgram capital among listed Wells. It cannot pick unregistered pools or go below the oracle `minOut` on Well swaps.
- The guardian can grief only by pausing. It cannot block `withdraw`/`redeem`/`redeemInKind` on Wells, lender exits, `repay`, `release` or `liquidate`.

### V4SwapAdapter hooks and native hop

`setPool` accepts hookless pools or pools whose hook is on the owner's allowlist (`setHookAllowed`). The hook is re-checked per hop at swap time, so revoking a hook blocks existing registrations. Native HYPE (`address(0)`) may only be an intermediate hop (for example `[USDC, HYPE, WELL]`); `swap` rejects it as `tokenIn` or `tokenOut`, so the adapter only ever settles and takes ERC-20s and the native deltas net to zero inside the unlock. `WellPositionV4` still rejects all hooked pools. If $WELL's pool turns out to be hooked, reviewers should check: whether hook return deltas keep `received` and the final `take` consistent; whether the hook can make a hop fail the exact-input `PartialFill` check (a DoS on drawdowns); whether the hook can revert, reprice or be reconfigured by a third party; re-entrancy into the adapter or PoolManager; and whether `$WELL.burn` has side effects.

---

## 4. Invariants to try to break

| # | Invariant | Where enforced |
|---|---|---|
| I-1 | A depositor or exiter cannot lower the share price at other holders' expense, beyond rounding. Deposits harvest first and mint at the pre-deposit price. On USDC exits, `_raiseUsdc` measures the drop in `totalAssets` and charges it to the exiter: extra shares in `withdraw`, a reduced payout in `redeem` | `Well.deposit/mint/withdraw/redeem`, `_raiseUsdc` |
| I-2 | Share value can't be moved through the pool. `totalAssets` prices the position's principal at the **oracle-implied** sqrtPrice and idle stock token at the oracle price. Pool spot is used only by `_checkPool` and for liquidity sizing in `enter` | `Well.totalAssets`, `WellPositionV4.balances/_oracleSqrtPrice` |
| I-3 | In-kind exits never need a price and are never blocked by pause or staleness. **Caveat:** they still depend on the PositionManager and PoolManager being live, and on the stock token and USDC being transferable | `Well.redeemInKind`, `BasketProgram.redeemInKind` |
| I-4 | In-kind payouts are pro-rata and round down, so remaining holders are not diluted | `Math.mulDiv` floor in both `redeemInKind` |
| I-5 | Protocol share ≤ 30% (`MAX_PROTOCOL_SHARE_BPS = 3000`). A share change harvests pending fees at the old rate first | `Well.setProtocolShareBps` |
| I-6 | Every Well swap receives at least oracle value × (1 − `maxSwapLossBps`), measured by balance delta. `maxSwapLossBps` ≤ 300 | `Well._swapChecked` |
| I-7 | Staleness, a missing feed, a stale USDC feed, a down sequencer or grace window, or `oraclePaused()` makes `usdcValue`/`fromUsdcValue` revert and `isFresh` return false (never revert). This blocks `deposit`, `mint`, `withdraw`, `redeem`, `rebalance`, `borrow`, `release`-with-debt and `liquidate` | `WellOracle._read`, callers |
| I-8 | `DrawdownRetire` has no outflow except burned $WELL. Inputs leave only through `swapAdapter.swap`, whose output must be $WELL ≥ `minWellOut > 0`. Once $WELL is set it never changes; only `wellTokenSetter` can set it, once, and only if it was not fixed at deployment | `DrawdownRetire` |
| I-9 | FeeRouter sends only to `drawdownRetire`, and changing it takes ≥ 48h after `proposeDestination` | `FeeRouter` |
| I-10 | BorrowDesk `reserves` ≤ backing: after a bad-debt write-off, reserves are reduced by `min(reserves, written)` first, so later lenders' deposits are never claimable as reserves. `totalAssets = cash + debt − reserves` (floored at 0) | `BorrowDesk.liquidate`, `totalAssets` |
| I-11 | Lender withdrawals never take reserved cash: `maxWithdraw/maxRedeem` ≤ `cash − reserves` | `BorrowDesk._freeCash` |
| I-12 | After `borrow` or `release`, debt ≤ `collateralValue × ltvBps` at a fresh price | `_requireWithinLtv` |
| I-13 | Liquidation only when health factor < 1 at a fresh price. Repay ≤ close factor × debt; seized ≤ collateral. Remaining debt when collateral reaches 0 is written off | `BorrowDesk.liquidate` |
| I-14 | Risk-parameter bounds: `0 < ltv < liqThreshold ≤ 9000`, `liqThreshold × (1 + bonus) < 100%`, `0 < closeFactor ≤ 100%`, `maxCollateralShare ≤ 100%`, `reserveFactor ≤ 50%`; `0 < kink < 1e18` | `_setRisk`, `_setRates` |
| I-15 | Total pledged shares ≤ `maxCollateralShareBps` × Well supply, checked at pledge time only | `BorrowDesk.pledge` |
| I-16 | `repay` never needs a price and works while paused | `BorrowDesk.repay` |
| I-17 | `WellPositionV4` holds no tokens after any call. Only the bound Well can mutate it, and `bind` works once, by the deployer | `_sendToWell`, `onlyWell`, `bind` |
| I-18 | The adapter only swaps through owner-registered pools with a currently allowed hook (or none), consumes exactly `amountIn` on every hop (`PartialFill` otherwise), and never has native HYPE as `tokenIn`/`tokenOut`. Callers verify output by balance delta | `V4SwapAdapter`, `Well._swapChecked`, `DrawdownRetire.drawdown` |
| I-19 | Guardian actions only tighten: `pause`, `halt`, `lower*Cap` (reverts if raising) | all guardian functions |
| I-20 | ERC-4626 inflation resistance: `_decimalsOffset = 6` on Well, BorrowDesk and BasketProgram (plus seeding each Well at launch) | `_decimalsOffset` |
| I-21 | BasketProgram per-Well allocation ≤ `maxAllocationBps` of total assets after each `allocate` | `BasketProgram.allocate` |

---

## 5. Findings and accepted risks

Please do not report these as findings unless you show an impact beyond what is described.

| ID | Issue | Status |
|---|---|---|
| K-1 | **v4 contracts have no automated coverage.** `WellPositionV4`, `V4PoolMath` and the swap path of `V4SwapAdapter` need a live PoolManager; the unit suite uses `MockPosition` and `MockSwapAdapter` and tests only adapter pool registration | Open. Needs tests against a real Uniswap v4 deployment before launch; highest review priority |
| K-2 | **The deployer key can choose $WELL once.** If the protocol deploys before $WELL exists, `wellTokenSetter` sets it with no timelock. A compromised key before that call could point buy-and-burn at a worthless token, permanently. Fees at stake are only those accumulated before the call | Accepted. `set-well-token.js` checks decimals and a real `burn`; set promptly |
| K-3 | **Buy-and-burn waits for the $WELL pool.** Until the $WELL pool is registered on the adapter, `drawdown` reverts (`InvalidRoute`) and fees accumulate in `DrawdownRetire`, which they cannot leave by any other path | Accepted. `register-well-pool.js` prints the registration transactions; the keeper skips failed quotes |
| K-4 | **Fixed:** BorrowDesk reserves were not written down on a bad-debt write-off, so reserves booked on never-collected interest could exceed backing and be claimed out of later lenders' deposits | Fixed (`reserves -= min(reserves, written)`), with tests |
| K-5 | `WellRegistry.delist` keeps `indexPlusOne` set, so a delisted target can never be listed again (`AlreadyListed`). `delist` does not check `listed`, so a double delist succeeds and emits `Delisted` twice | Accepted (informational registry) |
| K-6 | `BorrowDesk.release` with `shares > collateralShares` reverts with `ZeroAmount`, a misleading error name | Accepted (cosmetic) |
| K-7 | `BorrowDesk.claimReserves` is permissionless. It can only send `min(reserves, cash)` to the immutable `feeRouter` | By design |
| K-8 | `V4SwapAdapter` constructor has no zero-address check on `hub_` or `poolManager_` | Accepted (deploy-time parameters from config) |
| K-9 | `maxAge` = 26h (93,600 s) by default for stock and USDC feeds. A price up to 26h old is accepted, and the gap across market closures is not bounded by a deviation trigger | Accepted tradeoff; tune per feed. `maxPoolDeviationBps` (2%) blocks deposits, USDC exits and rebalances when the pool drifts |
| K-10 | Weekend and holiday gap: the pool trades while the feed is paused, and the first Monday print can already be past liquidation thresholds | Conservative LTV 40% / liquidation 55%; concentration cap 30%; bad debt isolated per Credit Line |
| K-11 | No sequencer-uptime feed exists for Elysium. After a sequencer restart, stale prices within `maxAge` are accepted | `setSequencerFeed` once published; guardian pauses during chain incidents |
| K-12 | Keeper griefing: repeated rebalances each cost up to `maxSwapLossBps` of the swap | Guardian pause, keeper rotation. Rate limit or TWAP check deferred |
| K-13 | Keeper MEV on rebalance and drawdown swaps | Oracle `minOut` for Wells. DrawdownRetire has no $WELL oracle: bounded by `maxInputPerRun` and `minInterval` |
| K-14 | Position stuck: if the PositionManager is paused or broken, principal cannot be withdrawn, and `redeemInKind` also reverts because it calls `collectFees`/`withdrawPortion` | No migration function. A timelocked `migratePosition` is proposed |
| K-15 | Before the timelock calls `acceptOwnership()`, the deployer still owns `WellOracle`, `WellRegistry` and `V4SwapAdapter` and can call `setFeed`/`setPool`/`setHookAllowed` instantly | Operational: schedule acceptance immediately (`timelock-accept.js`) |
| K-16 | Reflexivity: large liquidations followed by USDC exits sell stock token into the same pool | Per-Well caps ($25k at launch), concentration cap |
| K-17 | Stock tokens are issuer products. Issuer, transfer-restriction and corporate-action risk is external | `oraclePaused()` gate where the token exposes it; out of scope |

### Other known behaviour

- `withdraw`/`redeem` on a Well also revert on pool deviation (`_checkPool`), not only on staleness. `redeemInKind` is the fallback.
- `Well.setHeldValueCap`, `DrawdownRetire.setInputLimit`/`setMinInterval`, `BorrowDesk.setCaps`, the BorrowDesk rate slopes and `WellOracle` `maxAge` have no upper bounds in code. They are timelocked only.
- The BorrowDesk concentration cap is checked at `pledge` only. Later Well supply decreases can push existing pledges above the ratio.
- Donations to a Well or to BasketProgram raise the share price, which benefits holders. `WellPositionV4.collectFees` sweeps any token balance the position contract holds, including donations, and books it as fees.
- `WellPositionV4.enter` reverts if a position already exists; `rebalance` always calls `exitAll` first. The interface NatSpec says "opens or tops up".
- Earlier static analysis (Slither) found no high-severity true positives; triaged items were reentrancy on `nonReentrant`/`onlyWell` paths, strict zero equality, intentionally unused return values where balance deltas are measured instead, and K-8. Re-run on the audit commit.

---

## 6. Build and test

Requires Node.js (LTS) and npm. All commands run from `contracts/`.

```bash
cd contracts
npm install
npx hardhat compile
npx hardhat test        # unit suite (contracts/test/unit), mocks only: 218 passing
npx hardhat coverage    # solidity-coverage over the unit suite
```

The core contracts in `src/` are covered by the unit suite. The v4 contracts (`WellPositionV4`, `V4SwapAdapter` swap path, `V4PoolMath`) are not (K-1).

---

## 7. Deployment plan

`contracts/scripts/deploy.js` (`npm run deploy:elysium`, normally through `launch.ps1`), with env `DEPLOYER_PRIVATE_KEY`, `ADMIN_MULTISIG`, `GUARDIAN_MULTISIG` (must differ from admin), `KEEPER_ADDRESS`, `TREASURY_MULTISIG`, and optionally `WELL_TOKEN_ADDRESS` (the script checks 18 decimals and that `burn(0)` does not revert). The script refuses a live deploy until `config/elysium.json` lists a USDC/USD feed and at least one launch stock with an address and price feed.

1. `TimelockController(172800, [admin], [admin], address(0))`.
2. $WELL: use `WELL_TOKEN_ADDRESS`; or, on a live deploy without it, leave it unset with the deployer as `wellTokenSetter`.
3. `WellOracle(owner = deployer, sequencerFeed or 0, usdcFeed, 93600, 6)`.
4. `V4SwapAdapter(owner = deployer, PoolManager, hub = USDC)`.
5. `DrawdownRetire($WELL or 0, adapter, admin = deployer, guardian, keeper, minInterval = 3600, setter)`; `setInputLimit(USDC, 250 USDC)`.
6. `FeeRouter(owner = timelock, DrawdownRetire)`.
7. `WellRegistry(owner = deployer)`.
8. For each launch Well: `oracle.setFeed(token, feed, 93600)`; `drawdown.setInputLimit(token, 0.5e18)`; `adapter.setPool(hookless token/USDC key)` with fee and tickSpacing from `config/elysium.pools.json`; deploy `WellPositionV4`; deploy `Well` (admin = timelock, cap = $25,000); `position.bind(well)`; `registry.list`.
9. For each Credit Line: `BorrowDesk` (admin = timelock). LTV 40%, liquidation threshold 55%, bonus 6%, close factor 50%, concentration 30%, reserve factor 10%. Rates: base 2%, slope1 6%, slope2 100%, kink 80%. Supply cap 10,000 USDC, borrow cap 5,000 USDC. Then `registry.list`.
10. `BasketProgram(admin = deployer, …)`; `listWell` for each Well; `registry.list`. Launches closed (`heldValueCap = 0`).
11. Handover: `DrawdownRetire` and `BasketProgram` grant `DEFAULT_ADMIN_ROLE` to the timelock and renounce it from the deployer; `WellOracle`, `WellRegistry` and `V4SwapAdapter` `transferOwnership(timelock)` (pending under Ownable2Step).
12. Writes `deployments/elysium.json` and prints the pending acceptances.

**After the script**

1. The admin multisig schedules `acceptOwnership()` on the oracle, registry and swap adapter through the timelock and executes it after 48h (`scripts/timelock-accept.js`). Until then the deployer owns these three (K-15).
2. Seed each Well with a small deposit; the keeper calls the first `rebalance`.
3. Set $WELL if needed (`set-token.ps1`), then register its pool (`scripts/register-well-pool.js`: direct deployer transactions before the handoff, a timelock `scheduleBatch`/`executeBatch` after; `setHookAllowed` is included for a hooked pool). For a HYPE-paired pool, a hookless HYPE/USDC pool must also be registered and the keeper route set to `[IN, USDC, HYPE, WELL]`.
4. Set the sequencer-uptime feed if one is published.
5. Raise caps gradually. Open BasketProgram with `setHeldValueCap` through the timelock.

---

## 8. Areas of concern (ranked)

1. **`WellPositionV4` and `V4PoolMath`** (no automated coverage). Oracle-implied valuation versus spot-based liquidity sizing in `enter` (`b0 - 1`, `b1 - 1`, `uint128` casts). `sqrtPriceFromAmounts` clamping and precision for 18-decimal stock tokens versus 6-decimal USDC in both token orders. `POOLS_SLOT` extsload correctness. Fee versus principal separation (`collectFees` before `withdrawPortion`). PositionManager action encoding.
2. **`V4SwapAdapter`.** Unlock-callback settlement (`sync`, `transfer`, `settle`, `take`), the `PartialFill` invariant, the native intermediate hop, hook allowlisting, the permissionless `swap`, pair overwrite in `setPool`, and default hub routing.
3. **`Well` exit accounting.** `withdraw` share math (`assets + loss` over `valueBefore`), `redeem` net payout, `_pullUsdc` sizing, and rounding directions. Can an exiter shift swap loss or rounding onto remaining holders, or extract value by combining `deposit` → `withdraw` / `redeemInKind` around harvests?
4. **`BorrowDesk` accounting.** Interest accrual (`_projected` uses pre-accrual utilization), `debtScaled` rounding, liquidation seize and repay math when collateral is insufficient, the bad-debt and reserves path (K-4), and whether `totalDebt` can drift from the sum of account debts.
5. **`WellOracle`.** Scale computation in `setFeed` (`token decimals + feed decimals − usdcDecimals`) for whatever feed decimals Elysium providers use, USDC conversion precision, sequencer logic (`startedAt` semantics), and whether the `oraclePaused()` staticcall can be spoofed or grief.
6. **Liveness of the "always exit" guarantees** (I-3, I-16) under PositionManager failure, stock token transfer restrictions, or `oraclePaused()`.
7. **`BasketProgram`.** Allocation ceiling check, `redeemInKind` with shares of paused or stale Wells, and `delistWell` swap-and-pop.
8. Governance and deployment ordering (K-15; `DrawdownRetire` does not enforce guardian ≠ admin).
9. `FeeRouter`, `DrawdownRetire` and `WellRegistry` (small, fully unit-covered).

---

## 9. Contact

- Point of contact: **[Your name / Telegram / email]**
- Repository: **[repo link]** (audit commit: final hash provided at kickoff)
- Preferred report format: Markdown or PDF with severity, affected file and line, and a proof-of-concept (a Hardhat test is preferred)
- Existing docs: `README.md`, `docs/OVERVIEW.md`, `docs/ARCHITECTURE.md`, `docs/RISK_REVIEW.md`, `docs/LAUNCH.md`
