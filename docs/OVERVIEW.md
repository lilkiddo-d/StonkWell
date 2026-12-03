# Stonkwell: project overview

## In one paragraph

Stonkwell is a DeFi protocol on **Elysium**, Kinetiq's Hyperliquid L2, that turns tokenized stocks into a yield product. A user deposits USDC, a dollar stablecoin, into a **Well**. There is one Well per stock, for example the META Well or the TSLA Well. The Well puts the USDC to work as liquidity in that stock's Uniswap v4 market (stock token / USDC) and earns fees from every trade. **70%** of those fees compound back into the Well for its holders. The other **30%** is automatically spent buying the protocol's token, **$WELL**, which is then burned. Well shares can also be pledged on the **Borrow Desk** to borrow USDC. Every price the protocol relies on comes from an independent price feed, is checked for freshness, and is never taken from the trading pool.

---

## 1. The problem it solves

Tokenized stocks are on-chain tokens that track the prices of US stocks and ETFs such as TSLA, NVDA, AAPL and META. People trade them against USDC on Uniswap, and those trades pay fees to whoever provides liquidity.

Earning those fees yourself is hard:

- **Concentrated liquidity needs active management.** On Uniswap v4 you choose a price range. If the stock moves out of that range, you stop earning, and your position drifts entirely into one asset.
- **Stock markets close, but chains don't.** Stock price feeds pause at night, over weekends and on holidays, while the pool keeps trading. A naive strategy can be exploited in that gap.
- **Some pools are traps.** Uniswap v4 pools can carry custom hooks or extreme fees that quietly drain anyone who routes through them.
- **The liquidity just sits there.** A raw LP position is hard to borrow against.

Stonkwell packages all of this into a single deposit: **sink USDC, hold a share, earn fees, exit whenever you want.**

---

## 2. How it works for a user

| Step | What happens |
|---|---|
| **Sink** | Deposit USDC into, say, the META Well. You receive Well shares that represent your portion of the Well's **Held Value**. |
| **The Well works** | A keeper places the Well's funds in a concentrated range around the oracle price and moves the range when the price moves. |
| **Fees compound** | Trading fees are collected on every deposit, exit and rebalance. 70% stays in the Well, so each share is worth more over time. |
| **Borrow (optional)** | Pledge your Well shares on the Borrow Desk and draw a USDC **Credit Line** against them. |
| **Exit** | Withdraw in USDC, or **redeem in kind** (receive the stock token and USDC directly). In-kind exits work even when markets are closed or the protocol is paused. |

### Vocabulary

| Stonkwell term | Meaning |
|---|---|
| Well (for example "META Well") | A managed liquidity vault for one stock token / USDC pair |
| Stock token (Equity Token) | A tokenized stock on Elysium, issued by a third party |
| Sinking into a Well | Depositing USDC |
| Held Value | The total value a Well holds, at the oracle price |
| Yield Rate | Recent fee income, annualized. Historical, not a forecast |
| Borrow Desk / Credit Line | Isolated USDC lending markets backed by Well shares |
| Programs | Managed strategies built from Wells and Credit Lines |
| Drawdown and retire | Using protocol fees to buy $WELL and burn it |
| $WELL | Stonkwell's fixed-supply token |

---

## 3. The economic model

### Fee split

```
Trading fees earned by a Well
 ├── 70%  → stays in the Well (compounds for Well holders)
 └── 30%  → FeeRouter → DrawdownRetire → swapped into $WELL → burned
```

- The 30% protocol share is capped **in code** at 30%. Governance can lower it but never raise it above that.
- **All** of the protocol share goes to drawdown and retire. No operations cut and no team wallet sits in the middle.
- The DrawdownRetire contract has **no withdrawal function**. Whatever it receives can only leave as burned $WELL.
- Redirecting the fee flow elsewhere requires a **public 48-hour delay**, so the community sees it coming.

### $WELL

- Needs 18 decimals and a working `burn`. If Stonkwell mints it, the supply is fixed at 1,000,000,000, minted once, with no owner and no mint function.
- Supply only goes down over time, as protocol fees retire it.
- $WELL grants no claim on profits or fees. The burn reduces supply; it does not support any price.
- Where $WELL trades (a Uniswap v4 pool paired with USDC or HYPE) is decided at launch.

### Borrow Desk economics

- Lenders deposit USDC and earn a variable interest rate.
- Borrowers pay a rate set by utilization: 2% base, rising to 8% at 80% utilization, then rising steeply above that to protect lender liquidity.
- 10% of interest goes to reserves, which also flow to the FeeRouter and therefore to drawdown and retire.

---

## 4. The system, component by component

| Contract | Role |
|---|---|
| **Well** | ERC-4626 vault, one per stock token. Holds the oracle-priced accounting, deposit caps, pause controls, fee harvesting and exit logic. |
| **WellPositionV4** | Manages the Well's Uniswap v4 liquidity position through Uniswap's official PositionManager. Rejects pools with hooks. |
| **V4SwapAdapter** | Executes swaps directly on Uniswap v4, only through pools that governance has explicitly registered. |
| **WellOracle** | Reads price feeds. Checks that prices are fresh and positive, converts through the USDC/USD feed, and blocks pricing while a stock token flags a corporate action (for example a split). |
| **FeeRouter** | Collects the protocol share and forwards all of it to DrawdownRetire. Anyone can trigger it. |
| **DrawdownRetire** | Swaps fees into $WELL and burns it, within per-run size limits and a minimum interval. |
| **WellToken** | The $WELL token, if Stonkwell mints it. |
| **BorrowDesk** | One isolated lending market per Well: lenders, borrowers, interest, liquidations. |
| **BasketProgram** | A multi-Well strategy that spreads one deposit across several Wells. Ships **closed** until governance opens it. |
| **WellRegistry** | On-chain directory of every Well, Credit Line and Program. |
| **TimelockController** | Holds admin power behind a 48-hour delay. |

More detail: [`ARCHITECTURE.md`](ARCHITECTURE.md).

### Key flows

**Deposit:** harvest pending fees, check that the pool price is within 2% of the oracle, mint shares at the current value.

**Rebalance (keeper):** close the range, swap to the right mix (must clear within 1% of the oracle price), then open the new range. It reverts if the price is stale, the pool has drifted, or the Well is paused.

**USDC exit:** pull the user's slice of the position and sell stock tokens for USDC within the 1% loss limit. **The exiting user pays their own swap cost**, so the holders who stay are unaffected. This is enforced and tested.

**In-kind exit:** return the user's share of stock tokens and USDC directly, with no swap and no price needed. This always works.

---

## 5. Safety design

### Prices can't be manipulated through the pool
Every valuation (share price, collateral value, even the value of the liquidity position itself) uses the **oracle price**, not the pool's live price. Someone who pushes the pool with a flash loan changes nothing that Stonkwell measures.

### Market hours are handled explicitly
Stock price feeds pause outside US market hours. When a price is stale (older than 26 hours by default), deposits, USDC exits, rebalances, borrowing and liquidations **stop automatically**. **In-kind exits and loan repayments never stop**, so users are never locked in.

### Roles are split, and nobody can take funds

| Role | Who | Can | Cannot |
|---|---|---|---|
| **Admin** | 48-hour timelock, controlled by a multisig | Unpause, raise caps, change parameters within hard limits | Act instantly; move user funds |
| **Guardian** | A separate multisig (enforced ≠ admin) | Pause, lower caps, halt drawdowns | Unpause, raise anything, move funds, block exits |
| **Keeper** | Operations wallet | Rebalance and run drawdowns within on-chain limits | Use unregistered pools or exceed loss limits |

No contract has a function that lets any role withdraw user deposits.

### Contained risk
- **Per-Well caps:** each launch Well opens with a $25,000 Held Value cap.
- **Isolated lending:** trouble in one Credit Line can't spread to another.
- **Concentration cap:** a single Credit Line can hold at most 30% of a Well's shares as collateral.
- **Conservative borrowing:** 40% maximum LTV and liquidation at 55%. A maximum-size loan survives a roughly 27% fall in price before it can be liquidated.
- **Inflation-attack protection:** ERC-4626 decimal offset, plus seeding each Well at launch.

---

## 6. Technology

- **Chain:** Elysium (chainId 99901), gas paid in HYPE
- **Contracts:** version 2.0.0. Solidity 0.8.26, OpenZeppelin 5.1, Uniswap v4 (MIT-licensed parts only), AggregatorV3-compatible price feeds
- **Tooling:** Hardhat, with unit tests on mocks
- **Frontend:** Next.js 14, wagmi and viem. Pages: Home, Wells, each Well's page, Borrow Desk, Programs and Docs
- **Keeper:** Node.js bot for rebalances, harvests, fee routing and drawdowns
- **Stablecoin:** USDC

### Launch configuration

| Item | Setting |
|---|---|
| Launch Wells | Chosen from the stock tokens live on Elysium with a price feed and a liquid pool |
| Held Value cap per Well | $25,000 |
| Credit Lines | Chosen at launch; $10,000 supply cap, $5,000 borrow cap each |
| Basket Program | Deployed closed |
| Timelock delay | 48 hours |

---

## 7. Current status

| Area | Status |
|---|---|
| Smart contracts | ✅ Written (2.0.0) |
| Unit tests | ✅ 218 passing (on mocks) |
| Uniswap v4 contracts against a live PoolManager | ⏳ Not yet tested |
| Deploy script, preflight, launch script | ✅ Ready; refuse a live deploy until stock tokens and feeds are configured |
| Web app | ✅ Builds; runs locally against a seeded demo chain |
| Keeper | ✅ Written; dry-run by default |
| Stock tokens on Elysium | ✅ Live (wrapped xStocks and EQX tokens) |
| Stock price feeds on Elysium | ⏳ Not live yet (HyperCore price precompile announced) |
| $WELL buy-and-burn through Montra | ✅ Proven on an Elysium fork |
| Independent audit | ⏳ Not started |
| Elysium deployment | ⏳ Not deployed |

---

## 8. Road to launch

1. **Stocks and feeds.** Wait for tokenized stocks and their price feeds on Elysium, then list them in `contracts/config/elysium.json`.
2. **Test and audit.** Test the Uniswap v4 contracts against a real v4 deployment, then get an independent security audit of Well, WellPositionV4, V4SwapAdapter, WellOracle and BorrowDesk.
3. **Governance setup.** Create the admin multisig and the guardian multisig (different signers), plus a keeper wallet.
4. **Deploy.** Run `launch.ps1`, then have the timelock accept ownership of the oracle, registry and swap adapter.
5. **Seed and open.** Seed each launch Well and open it at a $25k cap.
6. **Activate the burn.** Launch $WELL, choose its pool and register it, so drawdowns can start retiring $WELL.
7. **Harden.** Add a sequencer-uptime check once a feed is published for Elysium.
8. **Legal.** Get counsel review before opening to the public.
9. **Grow.** Raise caps gradually, add Wells and Credit Lines, then open Programs.

Step-by-step: [`LAUNCH.md`](LAUNCH.md).

### Planned Programs
- **Loop Program:** deposit, borrow against the shares, deposit again, up to a safe target. It unwinds automatically when risk rises.
- **Steady Range Program:** a wider, calmer range with fewer rebalances.
- **Market-Hours Program:** moves to USDC before weekends and holidays, and redeploys when markets reopen.

---

## 9. Key risks, stated plainly

- **Stock tokens are not shares.** They are products of their issuers. Holders are exposed to the issuer and usually get no shareholder rights.
- **Not principal-protected.** Well shares can lose value through stock price moves (impermanent loss), swap costs, or contract failure.
- **Weekend gaps.** Prices can jump when markets reopen, which can trigger liquidations on Credit Lines.
- **Smart-contract risk.** Tests and audits reduce risk but don't remove it.
- **Dependencies.** Price-feed providers, Uniswap v4, USDC, the stock token contracts and the Elysium sequencer are all third parties.

Full details: [`RISK_REVIEW.md`](RISK_REVIEW.md).

---

*Stonkwell is independent software and is not affiliated with Kinetiq, Hyperliquid, Uniswap Labs, any price-feed provider, any stock token issuer, or any company whose stock a token tracks. Nothing here is investment advice.*
