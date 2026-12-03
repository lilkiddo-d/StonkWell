# STONKWELL

Managed, oracle-guarded liquidity for tokenized stocks on **Elysium**, Kinetiq's Hyperliquid L2. You sink USDC into a **Well**, and the Well runs concentrated stock token / USDC liquidity on Uniswap v4. 70% of fees compound for Well holders; the other 30% is spent on **drawdown and retire** of $WELL (buy and burn). Well shares can back **Credit Lines** on the Borrow Desk.

- [`docs/OVERVIEW.md`](docs/OVERVIEW.md): full project write-up (what it is, how it works, economics, safety, status, roadmap)
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): contract-by-contract architecture, flows and governance
- [`docs/RISK_REVIEW.md`](docs/RISK_REVIEW.md): oracle staleness, guardian permissions, collateral valuation, and other findings
- [`docs/AUDIT.md`](docs/AUDIT.md): internal review of the 2.0.0 contracts (scope, invariants, known issues)
- [`docs/LAUNCH.md`](docs/LAUNCH.md): launch checklist (config, `launch.ps1`, preflight, timelock handoff, keeper, $WELL)

## Status

Elysium (chain 99901) has Uniswap v4, USDC and stock tokens live (wrapped xStocks wNVDAx, wSPYx, wQQQx and EQX tokens EQTSLA, EQSPCX, EQANT, listed in `contracts/config/elysium.json`). **There is no on-chain stock price feed on Elysium yet** (Kinetiq's HyperCore price precompile is announced), so Stonkwell is not deployed: the deploy script and preflight refuse a live deploy until each launch stock has a price feed. $WELL launches on the Montra launchpad, paired with HYPE; the buy-and-burn route through a Montra pool is proven by `test/fork/MontraRoute.fork.test.js`. See [`docs/LAUNCH.md`](docs/LAUNCH.md).

## Layout

```
contracts/   Hardhat project (Solidity 0.8.26, OpenZeppelin 5.1, Uniswap v4 MIT files only), version 2.0.0
  src/                 Well, WellOracle, FeeRouter, DrawdownRetire, WellToken, WellRegistry, BorrowDesk
  src/v4/              WellPositionV4 (PositionManager + Permit2), V4SwapAdapter (PoolManager unlock swaps), V4PoolMath
  src/programs/        BasketProgram
  src/mocks/           Mock tokens, feeds, position and swap venue (tests and local demo)
  test/unit/           Unit tests on mocks
  scripts/             deploy, preflight, probe-pools, register-well-pool, set-well-token, timelock-accept, export-abis
  config/elysium.json  Chain and Uniswap v4 addresses, USDC, price feeds, stock tokens, launch parameters, demo data
app/         Next.js 14 + wagmi/viem interface: Home, Wells, Well detail, Borrow Desk, Programs, Docs
keeper/      Node.js keeper bot (rebalance, harvest, fee routing, drawdown and retire)
launch.ps1   One-command launch (checks, deploy, website export); set-token.ps1 plugs in $WELL later
```

## Contracts

```bash
cd contracts
npm install
npm test                 # unit tests (218, on mocks)
npm run export-abis      # refresh app/src/generated
```

### Deploying

**Local demo** (mock tokens and feeds, seeded with deposits; uses the `demo` section of the config):
```bash
npx hardhat node                                   # terminal 1
npx hardhat run scripts/deploy.js --network localhost
npm run export-abis
```

**Elysium** (once stock tokens and feeds are live and listed in `config/elysium.json`): use `.\launch.ps1` from the repo root, which runs the checks and the deploy for you. See [`docs/LAUNCH.md`](docs/LAUNCH.md). The underlying command:
```bash
# set in the shell environment
DEPLOYER_PRIVATE_KEY=...
ADMIN_MULTISIG=0x...      # proposer/executor of the 48h timelock
GUARDIAN_MULTISIG=0x...   # must differ from admin
KEEPER_ADDRESS=0x...
TREASURY_MULTISIG=0x...   # receives the fixed $WELL supply if the script deploys WellToken
WELL_TOKEN_ADDRESS=0x...  # optional: an existing $WELL (18 decimals, burn(uint256)); leave unset to set it later
ELYSIUM_RPC_URL=...       # optional: private RPC (default https://rpc.elysium.kinetiq.xyz)
npm run deploy:elysium
npm run export-abis
```

The script writes `contracts/deployments/elysium.json`. Afterwards the timelock must accept ownership of the oracle, registry and swap adapter (`scripts/timelock-accept.js`), and the $WELL pool must be registered on the swap adapter (`scripts/register-well-pool.js`) before drawdowns can run. Gas on Elysium is paid in HYPE.

## App

```bash
cd app
npm install
npm run dev                                     # Elysium only
$env:NEXT_PUBLIC_ENABLE_LOCAL="1"; npm run dev  # also shows the local Hardhat deployment
npm run build
```

The app reads addresses from `app/src/generated/deployments.ts`. Before a deployment is exported, it shows "not live yet" states. Set `NEXT_PUBLIC_ELYSIUM_RPC_URL` to use a private RPC, and `NEXT_PUBLIC_WELL_TRADE_URL` to show a "Trade $WELL" link once $WELL trades.

## Launch parameters (`contracts/config/elysium.json`)

- **Wells:** chosen at launch from the stock tokens available on Elysium (`launch.wells`), each with a $25,000 Held Value cap and a 30% protocol share.
- **Credit Lines** (`launch.creditLines`): 40% LTV, 55% liquidation threshold, 6% bonus, 50% close factor, 30% concentration cap, 10% reserve factor; $10,000 supply cap and $5,000 borrow cap.
- **Drawdowns:** at most 250 USDC (or 0.5 stock token) per run, at most one run per hour.
- **Basket Program:** deployed closed (cap 0).
- **Timelock:** 48 hours. The FeeRouter destination change has its own 48-hour delay.

## License

MIT. Stonkwell is original code. The only Uniswap v4-core files used are MIT-licensed; no BUSL files are included.
