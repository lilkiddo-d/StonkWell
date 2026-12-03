// Deploys Stonkwell.
//   Local demo (mocks, seeded):  npx hardhat run scripts/deploy.js
//   Elysium:                     npx hardhat run scripts/deploy.js --network elysium
// Live deploys read roles from env: ADMIN_MULTISIG, GUARDIAN_MULTISIG, KEEPER_ADDRESS, TREASURY_MULTISIG.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const config = require("../config/elysium.json");

// DEPLOY_LIVE=1 runs the live path on a mainnet fork (FORK=1) as a dry run.
const LIVE = network.name === "elysium" || process.env.DEPLOY_LIVE === "1";
const REAL_ROLES = network.name === "elysium";
// Live deploys use the launch lists; the local demo uses mock tokens for the demo lists.
const WELLS = LIVE ? config.launch.wells : config.demo.wells;
const CREDIT_LINES = LIVE ? config.launch.creditLines : config.demo.creditLines;
const usdcUnits = (n) => ethers.parseUnits(String(n), 6);
const wad = (n) => ethers.parseEther(String(n));

async function deploy(name, args = []) {
  const c = await ethers.deployContract(name, args);
  await c.waitForDeployment();
  console.log(`  ${name.padEnd(18)} ${await c.getAddress()}`);
  return c;
}

async function main() {
  if (LIVE) assertLaunchable();
  const [deployer, ...rest] = await ethers.getSigners();
  const roles = REAL_ROLES
    ? {
        admin: required("ADMIN_MULTISIG"),
        guardian: required("GUARDIAN_MULTISIG"),
        keeper: required("KEEPER_ADDRESS"),
        treasury: required("TREASURY_MULTISIG"),
      }
    : { admin: rest[0].address, guardian: rest[1].address, keeper: rest[2].address, treasury: rest[0].address };
  if (roles.admin.toLowerCase() === roles.guardian.toLowerCase()) throw new Error("admin and guardian must differ");

  console.log(`Deploying Stonkwell to ${network.name} from ${deployer.address}`);
  const out = { network: network.name, chainId: Number((await ethers.provider.getNetwork()).chainId), roles, wells: {}, creditLines: {} };

  const delay = LIVE ? config.launch.timelockDelaySeconds : 60;
  const timelock = await deploy("TimelockController", [delay, [roles.admin], [roles.admin], ethers.ZeroAddress]);
  out.timelock = await timelock.getAddress();

  const env = LIVE ? liveEnv() : await localEnv(deployer);
  out.usdc = env.usdc;

  // A live deploy can go out before $WELL exists (launching it after the protocol is live): DrawdownRetire
  // then starts without a token and the deployer sets it once with scripts/set-well-token.js. The local demo
  // always mints its own $WELL.
  const pendingWell = LIVE && !process.env.WELL_TOKEN_ADDRESS;
  const wellToken = process.env.WELL_TOKEN_ADDRESS
    ? await existingWellToken(process.env.WELL_TOKEN_ADDRESS)
    : pendingWell
      ? null
      : await deploy("WellToken", [roles.treasury, wad(config.launch.wellTokenSupply)]);
  out.wellToken = wellToken ? await wellToken.getAddress() : null;
  out.wellTokenSetter = pendingWell ? deployer.address : null;
  if (pendingWell) console.log(`  ${"WellToken".padEnd(18)} not yet: set it after the $WELL launch with scripts/set-well-token.js`);

  const oracle = await deploy("WellOracle", [
    deployer.address,
    env.sequencerFeed,
    env.usdcFeed,
    config.priceFeeds.usdcMaxAge,
    config.tokens.usdc.decimals,
  ]);
  out.oracle = await oracle.getAddress();

  const swap = LIVE
    ? await deploy("V4SwapAdapter", [deployer.address, config.uniswap.poolManager, env.usdc])
    : env.swap;
  out.swapAdapter = await swap.getAddress();
  if (LIVE) {
    // Buy-and-burn route: fee token → USDC → native HYPE → $WELL. $WELL launches on Montra, behind its LaunchHook
    // and paired with HYPE. The hook and the hookless HYPE / USDC leg are set now while the deployer still owns the
    // adapter; the $WELL pool itself is registered once $WELL exists, with scripts/register-well-pool.js.
    if (config.wellPool.hook) await (await swap.setHookAllowed(config.wellPool.hook, true)).wait();
    const h = config.uniswap.hypeUsdcPool;
    await (await swap.setPool({ currency0: ethers.ZeroAddress, currency1: env.usdc, fee: h.fee, tickSpacing: h.tickSpacing, hooks: ethers.ZeroAddress })).wait();
    console.log(`  ${config.wellPool.hook ? "Montra hook allowed, " : ""}HYPE/USDC ${h.fee}/${h.tickSpacing} pool registered`);
  }

  const drawdown = await deploy("DrawdownRetire", [
    wellToken ?? ethers.ZeroAddress,
    swap,
    deployer.address,
    roles.guardian,
    roles.keeper,
    config.launch.drawdownMinIntervalSeconds,
    pendingWell ? deployer.address : ethers.ZeroAddress,
  ]);
  out.drawdownRetire = await drawdown.getAddress();
  // Small per-run buys: a young $WELL pool is thin, so large buys move its price a lot.
  await (await drawdown.setInputLimit(env.usdc, usdcUnits(config.launch.drawdownMaxUsdcPerRun))).wait();

  const feeRouter = await deploy("FeeRouter", [out.timelock, drawdown]);
  out.feeRouter = await feeRouter.getAddress();

  const registry = await deploy("WellRegistry", [deployer.address]);
  out.registry = await registry.getAddress();

  for (const ticker of WELLS) {
    const t = env.equity[ticker];
    await (await oracle.setFeed(t.address, t.feed, config.priceFeeds.equityMaxAge)).wait();
    await (await drawdown.setInputLimit(t.address, wad(config.launch.drawdownMaxEquityPerRun))).wait();

    let position;
    if (LIVE) {
      const key = poolKey(t.address, env.usdc, t.fee, t.tickSpacing);
      await (await swap.setPool(key)).wait();
      position = await deploy("WellPositionV4", [
        config.uniswap.poolManager,
        config.uniswap.positionManager,
        config.uniswap.permit2,
        oracle,
        key,
        t.address,
        env.usdc,
      ]);
    } else {
      position = await deploy("MockPosition", [t.address, env.usdc, usdcUnits(t.price)]);
    }

    const well = await deploy("Well", [
      {
        usdc: env.usdc,
        equityToken: t.address,
        position: await position.getAddress(),
        oracle: out.oracle,
        swapAdapter: out.swapAdapter,
        feeRouter: out.feeRouter,
        admin: out.timelock,
        guardian: roles.guardian,
        keeper: roles.keeper,
        heldValueCap: usdcUnits(config.launch.heldValueCapUsdc),
      },
      `Stonkwell ${ticker} Well Share`,
      `w${ticker}`,
    ]);
    await (await position.bind(well)).wait();
    await (await registry.list(well, 0, ticker)).wait();
    out.wells[ticker] = { well: await well.getAddress(), position: await position.getAddress(), equityToken: t.address, name: t.name };
  }

  const cl = config.launch.creditLine;
  for (const ticker of CREDIT_LINES) {
    const desk = await deploy("BorrowDesk", [
      out.wells[ticker].well,
      out.feeRouter,
      out.timelock,
      roles.guardian,
      cl.risk,
      {
        baseRatePerYear: wad(cl.rates.baseRatePerYear),
        slope1PerYear: wad(cl.rates.slope1PerYear),
        slope2PerYear: wad(cl.rates.slope2PerYear),
        kinkUtilization: wad(cl.rates.kinkUtilization),
      },
      usdcUnits(cl.supplyCapUsdc),
      usdcUnits(cl.borrowCapUsdc),
      `Stonkwell ${ticker} Credit Line Share`,
      `cl${ticker}`,
    ]);
    await (await registry.list(desk, 1, ticker)).wait();
    out.creditLines[ticker] = await desk.getAddress();
  }

  const basket = await deploy("BasketProgram", [
    env.usdc,
    deployer.address,
    roles.guardian,
    roles.keeper,
    "Stonkwell Basket Share",
    "pBASKET",
  ]);
  for (const ticker of WELLS) await (await basket.listWell(out.wells[ticker].well)).wait();
  await (await registry.list(basket, 2, "BASKET")).wait();
  out.basketProgram = await basket.getAddress();

  if (!LIVE) await seedLocal(out, env, basket, rest);

  console.log("Handing governance to the timelock");
  const ADMIN = ethers.ZeroHash;
  for (const c of [drawdown, basket]) {
    await (await c.grantRole(ADMIN, out.timelock)).wait();
    await (await c.renounceRole(ADMIN, deployer.address)).wait();
  }
  for (const c of [oracle, registry, ...(LIVE ? [swap] : [])]) {
    await (await c.transferOwnership(out.timelock)).wait();
  }
  out.pendingTimelockAcceptances = [out.oracle, out.registry, ...(LIVE ? [out.swapAdapter] : [])];

  const label = REAL_ROLES ? network.name : LIVE ? "fork" : network.name;
  const file = path.join(__dirname, "..", "deployments", `${label}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${path.relative(process.cwd(), file)}`);
  console.log("Next: schedule acceptOwnership() through the timelock for:", out.pendingTimelockAcceptances.join(", "));
}

// DrawdownRetire stores the token immutably and calls burn(uint256) on it, so reject anything that can't burn.
async function existingWellToken(address) {
  if (!ethers.isAddress(address)) throw new Error("WELL_TOKEN_ADDRESS is not a valid address");
  if ((await ethers.provider.getCode(address)) === "0x") throw new Error(`No contract at WELL_TOKEN_ADDRESS ${address}`);
  const token = await ethers.getContractAt("WellToken", address);
  const [symbol, decimals, supply] = await Promise.all([token.symbol(), token.decimals(), token.totalSupply()]);
  if (decimals !== 18n) throw new Error(`$WELL must have 18 decimals, got ${decimals}`);
  try {
    await token.burn.staticCall(0);
  } catch {
    throw new Error(`Token at ${address} does not support burn(uint256), which DrawdownRetire requires`);
  }
  console.log(`  ${"WellToken".padEnd(18)} ${address} (existing ${symbol}, supply ${ethers.formatEther(supply)})`);
  return token;
}

function required(name) {
  const v = process.env[name];
  if (!v || !ethers.isAddress(v)) throw new Error(`${name} must be set to an address for live deploys`);
  return v;
}

function poolKey(equity, usdc, fee, tickSpacing) {
  const [currency0, currency1] = BigInt(equity) < BigInt(usdc) ? [equity, usdc] : [usdc, equity];
  return { currency0, currency1, fee, tickSpacing, hooks: ethers.ZeroAddress };
}

// Elysium has Uniswap v4 and USDC, but stock tokens and their price feeds are not live there yet. Refuse a
// live deploy until config/elysium.json lists them, rather than deploying Wells with nothing to hold.
function assertLaunchable() {
  const problems = [];
  if (!config.priceFeeds.usdcUsdFeed) problems.push("priceFeeds.usdcUsdFeed is not set");
  if (config.launch.wells.length === 0) problems.push("launch.wells is empty");
  for (const ticker of [...config.launch.wells, ...config.launch.creditLines]) {
    const t = config.equityTokens[ticker];
    if (!t || !ethers.isAddress(t.address || "")) problems.push(`equityTokens.${ticker}.address is missing`);
    else if (!ethers.isAddress(t.priceFeed || "")) problems.push(`equityTokens.${ticker}.priceFeed is missing`);
  }
  for (const ticker of config.launch.creditLines) {
    if (!config.launch.wells.includes(ticker)) problems.push(`credit line ${ticker} has no Well in launch.wells`);
  }
  if (problems.length) {
    throw new Error(`Not ready to deploy on Elysium (config/elysium.json):\n  - ${problems.join("\n  - ")}`);
  }
}

function liveEnv() {
  const poolsFile = path.join(__dirname, "..", "config", "elysium.pools.json");
  const pools = fs.existsSync(poolsFile) ? require(poolsFile) : {};
  const equity = {};
  for (const ticker of config.launch.wells) {
    const t = config.equityTokens[ticker];
    const p = pools[ticker] && pools[ticker].pool;
    equity[ticker] = {
      address: t.address,
      feed: t.priceFeed,
      name: t.name,
      fee: p ? p.fee : config.uniswap.defaultFee,
      tickSpacing: p ? p.tickSpacing : config.uniswap.defaultTickSpacing,
    };
  }
  return {
    usdc: config.tokens.usdc.address,
    usdcFeed: config.priceFeeds.usdcUsdFeed,
    sequencerFeed: config.priceFeeds.sequencerUptimeFeed || ethers.ZeroAddress,
    equity,
  };
}

async function localEnv(deployer) {
  console.log("Local demo: deploying mock USDC, Equity Tokens, feeds and swap venue");
  const usdc = await deploy("MockERC20", ["USD Coin", "USDC", 6]);
  const usdcFeed = await deploy("MockAggregator", [8, 100_000_000]);
  const swap = await deploy("MockSwapAdapter");
  await (await usdc.mint(swap, usdcUnits(100_000_000))).wait();
  const equity = {};
  for (const ticker of config.demo.wells) {
    const price = config.demo.prices[ticker];
    const name = config.demo.names[ticker];
    const token = await deploy("MockStockToken", [`${name} Stock Token`, ticker]);
    const feed = await deploy("MockAggregator", [8, Math.round(price * 1e8)]);
    await (await token.mint(swap, wad(1_000_000))).wait();
    await (await swap.setRate(token, usdc, (usdcUnits(price) * 10n ** 18n) / 10n ** 18n)).wait();
    await (await swap.setRate(usdc, token, (10n ** 36n) / usdcUnits(price))).wait();
    equity[ticker] = { address: await token.getAddress(), feed: await feed.getAddress(), name, price, token };
  }
  return { usdc: await usdc.getAddress(), usdcToken: usdc, usdcFeed: await usdcFeed.getAddress(), sequencerFeed: ethers.ZeroAddress, swap, equity };
}

async function seedLocal(out, env, basket, [, , keeper, demoUser]) {
  console.log("Seeding demo balances and positions");
  const usdc = env.usdcToken;
  await (await usdc.mint(demoUser.address, usdcUnits(250_000))).wait();
  await (await basket.setHeldValueCap(usdcUnits(100_000))).wait();
  for (const [ticker, w] of Object.entries(out.wells)) {
    const well = await ethers.getContractAt("Well", w.well);
    await (await usdc.connect(demoUser).approve(well, usdcUnits(5_000))).wait();
    await (await well.connect(demoUser).deposit(usdcUnits(5_000), demoUser.address)).wait();
    await (await well.connect(keeper).rebalance(-600, 600, true, usdcUnits(2_500), "0x")).wait();
    const position = await ethers.getContractAt("MockPosition", w.position);
    const price = env.equity[ticker].price;
    await (await position.accrueFees(wad((25 / price).toFixed(6)), usdcUnits(25))).wait();
    await (await well.harvest()).wait();
  }
  for (const [, desk] of Object.entries(out.creditLines)) {
    const d = await ethers.getContractAt("BorrowDesk", desk);
    await (await usdc.connect(demoUser).approve(d, usdcUnits(8_000))).wait();
    await (await d.connect(demoUser).deposit(usdcUnits(8_000), demoUser.address)).wait();
  }
  out.demoUser = demoUser.address;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
