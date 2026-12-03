const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const USDC = (n) => ethers.parseUnits(String(n), 6);
const EQ = (n) => ethers.parseUnits(String(n), 18);
const FEED = (n) => ethers.parseUnits(String(n), 8);
const WAD = 10n ** 18n;

/** Rate for MockSwapAdapter: out = in * rate / 1e18. */
function rate(outPerInUnit, inDecimals, outDecimals) {
  return (ethers.parseUnits(String(outPerInUnit), outDecimals) * WAD) / 10n ** BigInt(inDecimals);
}

async function deployWell(ctx, ticker, price) {
  const { admin, guardian, keeper, usdc, oracle, swap, feeRouter } = ctx;
  const equity = await ethers.deployContract("MockStockToken", [`${ticker} Equity Token`, ticker]);
  const feed = await ethers.deployContract("MockAggregator", [8, FEED(price)]);
  await oracle.connect(admin).setFeed(equity, feed, 3600);

  const position = await ethers.deployContract("MockPosition", [equity, usdc, USDC(price)]);
  const well = await ethers.deployContract("Well", [
    {
      usdc: await usdc.getAddress(),
      equityToken: await equity.getAddress(),
      position: await position.getAddress(),
      oracle: await oracle.getAddress(),
      swapAdapter: await swap.getAddress(),
      feeRouter: await feeRouter.getAddress(),
      admin: admin.address,
      guardian: guardian.address,
      keeper: keeper.address,
      heldValueCap: USDC(1_000_000),
    },
    `Stonkwell ${ticker} Well`,
    `w${ticker}`,
  ]);
  await position.bind(well);

  await swap.setRate(equity, usdc, rate(price, 18, 6));
  await swap.setRate(usdc, equity, rate(1 / price, 6, 18));
  await equity.mint(swap, EQ(1_000_000));
  return { equity, feed, position, well };
}

async function baseFixture() {
  const [admin, guardian, keeper, alice, bob, carol] = await ethers.getSigners();

  const usdc = await ethers.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const sequencer = await ethers.deployContract("MockAggregator", [0, 0]);
  const now = await time.latest();
  await sequencer.set(0, now - 7200, now);
  const usdcFeed = await ethers.deployContract("MockAggregator", [8, FEED(1)]);
  const oracle = await ethers.deployContract("WellOracle", [admin.address, sequencer, usdcFeed, 90_000, 6]);

  const swap = await ethers.deployContract("MockSwapAdapter");
  const wellToken = await ethers.deployContract("WellToken", [admin.address, EQ(1_000_000_000)]);
  const drawdown = await ethers.deployContract("DrawdownRetire", [
    wellToken,
    swap,
    admin.address,
    guardian.address,
    keeper.address,
    3600,
    ethers.ZeroAddress,
  ]);
  const feeRouter = await ethers.deployContract("FeeRouter", [admin.address, drawdown]);

  await usdc.mint(swap, USDC(100_000_000));
  await wellToken.connect(admin).transfer(swap, EQ(100_000_000));
  await swap.setRate(usdc, wellToken, rate(100, 6, 18));

  for (const user of [alice, bob, carol]) await usdc.mint(user, USDC(1_000_000));

  const ctx = { admin, guardian, keeper, alice, bob, carol, usdc, usdcFeed, sequencer, oracle, swap, wellToken, drawdown, feeRouter };
  const amd = await deployWell(ctx, "AMD", 150);
  return { ...ctx, amd };
}

async function sink(ctx, well, user, amount) {
  await ctx.usdc.connect(user).approve(well, amount);
  await well.connect(user).deposit(amount, user.address);
}

module.exports = { USDC, EQ, FEED, WAD, rate, deployWell, baseFixture, sink };
