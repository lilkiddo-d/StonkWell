# Stonkwell risk review

This is an internal pre-audit note for the 2.0.0 contracts on Elysium. It covers oracle staleness, pause and guardian permissions, collateral valuation, and other risks found while building. It is **not** a substitute for an independent audit.

## 1. Oracle staleness

**Facts.** `WellOracle` reads any AggregatorV3-compatible USD feed (Chainlink, RedStone push, Chronicle and others expose this interface). No stock price feeds are published on Elysium yet; the feed provider, decimals, heartbeat and deviation threshold will be set from whatever goes live. Stock feeds generally follow market hours: they stop updating over weekends and US market holidays. USDC has its own USD feed. No sequencer-uptime feed has been published for Elysium.

**Controls in `WellOracle`:**
- `answer > 0`, `updatedAt <= now`, and `now - updatedAt <= maxAge` for both the stock feed and the USDC feed. A feed that reverts counts as unpriced.
- Prices are converted through USDC/USD, so a USDC depeg is priced in rather than assumed away.
- If the stock token exposes `oraclePaused()` (some stock tokens raise it while a split or dividend multiplier is being applied), `true` makes the price unusable. Tokens without the function are unaffected.
- An optional sequencer-uptime check with a 1-hour grace period, which the owner can set once a feed exists.
- `isFresh()` never reverts, so views and UIs degrade gracefully.

**What stale means for users.** Sinking, USDC exits, rebalances, borrowing and liquidation all revert. `redeemInKind` and `repay` always work, so users are never locked in.

**Residual risks and tradeoffs:**
- **`maxAge` = 26 hours by default** (a 24-hour heartbeat plus 2 hours). Set it per feed to match the real heartbeat. Tighter blocks everything during quiet sessions; looser admits older prices. Within the window, a price can be up to `maxAge` old while the real market has moved. A deviation trigger bounds this during market hours, but not across a closure.
- **Weekend gap.** Between the Friday close and staleness, the pool can trade on news while the oracle cannot. `maxPoolDeviationBps` (2%) makes deposits, USDC exits and rebalances revert once the pool drifts, which protects the Well from entering at a bad price.
- **No sequencer feed.** If the sequencer halts and restarts, the first blocks may carry stale prices that `maxAge` still accepts. **Action:** set the sequencer feed as soon as one exists. Until then, the guardian should pause during any announced chain incident.
- **Feed quality is unknown until feeds launch.** Before listing a stock, check the feed's decimals, heartbeat, deviation threshold, market-hours behaviour and whether it already accounts for splits and dividends.

## 2. Pause and guardian permissions

| Role | Holder | Can | Cannot |
|---|---|---|---|
| Admin (`DEFAULT_ADMIN_ROLE` / owner) | `TimelockController`, 48h, proposer/executor = admin multisig | Unpause; raise caps; set fee share (at most 30%) and risk limits (within hard maxima); list pools and allow hooks; set feeds; change the FeeRouter destination (plus a separate 48h) | Bypass the delay. Take funds: no contract has a sweep or withdraw function for user assets |
| Guardian | Separate multisig; `Well`, `BorrowDesk` and `BasketProgram` constructors enforce guardian ≠ admin | Pause sinking, rebalances and borrowing; lower Held Value and Credit Line caps; halt drawdowns | Unpause, raise anything, move funds, or block exits |
| Keeper | Hot wallet | `rebalance` within oracle deviation and swap-loss limits; `drawdown` within per-token run limits and minimum interval; allocate Basket capital | Choose unregistered pools, exceed `maxSwapLossBps`, or set `minWellOut = 0` |
| Deployer | Launch wallet | Until the handoff executes: owns the oracle, registry and swap adapter. If deployed without $WELL: set $WELL once | Change $WELL after it is set |

**Residual risks:**
- **Keeper griefing.** A compromised keeper can churn rebalances. Each one costs up to `maxSwapLossBps` (1% by default, 3% hard cap) of the swapped amount. It can also place the range away from the market so the Well earns nothing. Mitigation: the guardian pauses and the admin rotates the keeper. Recommended: a keeper rate limit or TWAP-based range validation in a later version.
- **Oracle owner.** Setting feeds is an admin action under the 48h timelock. A malicious feed would be visible for 48 hours before it takes effect.
- **Ownership acceptance.** After deploy, the oracle, registry and swap adapter wait for the timelock to call `acceptOwnership()` (`scripts/timelock-accept.js`). Until then, the deployer key can change feeds and pools instantly, so the handoff must be scheduled immediately and the key kept safe.
- **One-time $WELL setter.** If the protocol deploys before $WELL exists, the deployer key sets the token with no timelock. A compromised key before that call could point the buy-and-burn at a worthless token, permanently. `set-well-token.js` checks decimals and `burn`; set the token promptly.

## 3. Collateral valuation (Borrow Desk)

- **Oracle only.** Well shares are valued as `convertToAssets(shares)`. `totalAssets` prices the position's principal at the oracle-implied sqrtPrice, not at pool spot, so a flash-loan move of the v4 pool does not change collateral value.
- **Haircuts.** Credit Lines launch with a 40% maximum LTV, a 55% liquidation threshold, a 6% bonus and a 50% close factor. A position opened at maximum LTV survives a roughly 27% fall in the collateral price before it can be liquidated.
- **Monday-open gap.** Liquidation needs a fresh price, so liquidations wait over weekends and the first fresh print can already be past the threshold. Bad debt is written off if collateral hits zero: first against the Credit Line's reserves (which were booked on the same uncollected interest), then pro rata against lenders. The conservative LTV and the concentration cap (`maxCollateralShareBps` = 30% of a Well's supply per Credit Line) bound this.
- **Liquidity of collateral.** Liquidators receive Well shares, not USDC. When feeds are stale they can still `redeemInKind` and sell the stock token elsewhere, so the liquidation path does not depend on the Well's USDC exit.
- **Reflexivity.** Large liquidations followed by USDC exits sell stock token into the same pool. The concentration cap and per-Well Held Value caps limit how large this can get.

## 4. Other findings

| Risk | Status |
|---|---|
| **Swap-loss socialization.** USDC exits sell stock token; the cost is charged to the exiter, since shares are burned at the oracle value while the swap cost comes from the payout | Mitigated. The exiter bears their own slippage, bounded by `maxSwapLossBps` |
| **Fee-trap pools.** Pools with hooks or extreme fees can drain anyone who routes through them | Mitigated. Wells use only hookless pools (`WellPositionV4` rejects hooks); the swap adapter uses only owner-registered pools, and hooks only if explicitly allowlisted |
| **Thin or broken pools** | `probe-pools.js` and the preflight check each launch stock's pool for liquidity and distance from the feed; only liquid pools within 2% are launched |
| **Share-inflation / donation attack on the first deposit** | Mitigated. `_decimalsOffset = 6`; seeding each Well is recommended |
| **Keeper MEV on rebalance swaps** | Bounded by the oracle `minOut`. Submit through a private RPC if one exists on the chain |
| **Position stuck** (for example PositionManager paused or broken) | `redeemInKind` also depends on the PositionManager, so position principal would need a governance migration. Recommend adding a timelocked `migratePosition` |
| **$WELL drawdown before a $WELL pool is registered** | `DrawdownRetire` holds inputs until the pool is registered on the swap adapter. Nothing can leave except as burned $WELL |
| **No $WELL price feed** | Drawdown `minWellOut` comes from a same-block quote, which protects against movement before inclusion but not against an already-manipulated pool. `maxInputPerRun` × `minInterval` is the real bound; keep it small relative to the $WELL pool's depth |
| **Untested v4 code paths** | `WellPositionV4`, `V4PoolMath` and the `V4SwapAdapter` swap path need a live PoolManager and are not covered by the unit suite. They need test coverage against a real v4 deployment and the closest audit attention |
| **Stock token issuer risk** | Tokenized stocks are issuer products, not shares. Issuer, transfer-restriction and corporate-action risk is external; review each issuer's terms before listing |
| **Third-party code** | OpenZeppelin 5.1 and only the MIT-licensed files of Uniswap v4-core. BUSL files were not copied |

## Before mainnet
1. Wait for on-chain stock price feeds on Elysium (stock tokens are already live); review each feed and token before listing it.
2. Add tests for the v4 contracts against a real Uniswap v4 deployment.
3. Get an independent audit of `Well`, `WellPositionV4`, `V4SwapAdapter`, `WellOracle` and `BorrowDesk`.
4. Deploy the admin and guardian multisigs, deploy with `launch.ps1`, and have the timelock accept ownership.
5. Seed each Well; launch with a $25k Held Value cap per Well.
6. Register the $WELL pool and keep drawdown input limits small.
7. Set the sequencer-uptime feed once one is published.
8. Complete a legal review before opening to the public.
