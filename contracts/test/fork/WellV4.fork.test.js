// Mainnet-fork test of the full Well lifecycle on Ink's Uniswap v4, tokens and Chainlink feeds. Ink has no Equity
// Token / USDG pool yet, so the test creates one at the oracle price and seeds it from an outside LP.
// Run with: FORK=1 npx hardhat test
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const config = require("../../config/ink.json");

const TICKER = process.env.FORK_TICKER || "NVDA";
const usdgAmt = (n) => ethers.parseUnits(String(n), 6);

// Writes an ERC-20 balance straight into the fork's storage, trying slot 101 (the wrapped xStocks), then the usual low slots.
async function setBalance(token, holder, amount) {
  const address = await token.getAddress();
  const coder = ethers.AbiCoder.defaultAbiCoder();
  for (const base of [101, ...Array(60).keys()]) {
    const slot = ethers.keccak256(coder.encode(["address", "uint256"], [holder, base]));
    const before = await ethers.provider.getStorage(address, slot);
    await network.provider.send("hardhat_setStorageAt", [address, slot, ethers.toBeHex(amount, 32)]);
    if ((await token.balanceOf(holder)) === amount) return;
    await network.provider.send("hardhat_setStorageAt", [address, slot, before]);
  }
  throw new Error(`No balance slot found for ${address}`);
}

const sqrt = (n) => {
  let x = n, y = (n + 1n) / 2n;
  while (y < x) [x, y] = [y, (y + n / y) / 2n];
  return x;
};

describe(`Well on an Ink fork (${TICKER}/USDG)`, function () {
  let admin, guardian, keeper, alice, trader, lp;
  let usdg, equity, oracle, swap, position, well, feeRouter, key;

  before(async function () {
    [admin, guardian, keeper, alice, trader, lp] = await ethers.getSigners();
    const t = config.equityTokens[TICKER];
    usdg = await ethers.getContractAt("IERC20", config.tokens.usdg.address);
    equity = await ethers.getContractAt("IERC20", t.address);

    // Hardhat only runs calls on blocks of its own, so mine one on top of the fork first.
    await network.provider.send("hardhat_mine");
    await setBalance(usdg, alice.address, usdgAmt(20_000));
    await setBalance(usdg, trader.address, usdgAmt(200_000));

    oracle = await ethers.deployContract("WellOracle", [
      admin.address,
      config.chainlink.sequencerUptimeFeed,
      config.chainlink.usdgUsdFeed,
      config.chainlink.usdgMaxAge,
      6,
    ]);
    // Equity feeds stop updating while the market is closed. FORK_EQUITY_MAX_AGE (seconds) lets the suite run on weekends.
    await oracle.setFeed(t.address, t.chainlinkFeed, process.env.FORK_EQUITY_MAX_AGE || config.chainlink.equityMaxAge);

    const [c0, c1] = BigInt(t.address) < BigInt(config.tokens.usdg.address)
      ? [t.address, config.tokens.usdg.address]
      : [config.tokens.usdg.address, t.address];
    key = { currency0: c0, currency1: c1, fee: 3000, tickSpacing: 60, hooks: ethers.ZeroAddress };

    swap = await ethers.deployContract("V4SwapAdapter", [admin.address, config.uniswap.poolManager, config.tokens.usdg.address]);
    await swap.setPool(key);

    const wellToken = await ethers.deployContract("WellToken", [admin.address, ethers.parseEther("1000000000")]);
    const drawdown = await ethers.deployContract("DrawdownRetire", [wellToken, swap, admin.address, guardian.address, keeper.address, 3600, ethers.ZeroAddress]);
    feeRouter = await ethers.deployContract("FeeRouter", [admin.address, drawdown]);

    position = await ethers.deployContract("WellPositionV4", [
      config.uniswap.poolManager,
      config.uniswap.positionManager,
      config.uniswap.permit2,
      oracle,
      key,
      t.address,
      config.tokens.usdg.address,
    ]);
    well = await ethers.deployContract("Well", [
      {
        usdg: config.tokens.usdg.address,
        equityToken: t.address,
        position: await position.getAddress(),
        oracle: await oracle.getAddress(),
        swapAdapter: await swap.getAddress(),
        feeRouter: await feeRouter.getAddress(),
        admin: admin.address,
        guardian: guardian.address,
        keeper: keeper.address,
        heldValueCap: usdgAmt(1_000_000),
      },
      `Stonkwell ${TICKER} Well`,
      `w${TICKER}`,
    ]);
    await position.bind(well);

    // The pool: opened at the oracle price, with $500k a side from an outside LP across a wide range.
    const price = await oracle.usdgValue(equity, ethers.parseEther("1"));
    const [a0, a1] = c0 === t.address ? [ethers.parseEther("1"), price] : [price, ethers.parseEther("1")];
    const pm = new ethers.Contract(
      config.uniswap.poolManager,
      ["function initialize((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key, uint160 sqrtPriceX96) returns (int24)"],
      admin
    );
    await pm.initialize(key, sqrt((a1 << 192n) / a0));
    const lpPosition = await ethers.deployContract("WellPositionV4", [
      config.uniswap.poolManager,
      config.uniswap.positionManager,
      config.uniswap.permit2,
      oracle,
      key,
      t.address,
      config.tokens.usdg.address,
    ]);
    await lpPosition.bind(lp);
    await setBalance(usdg, await lpPosition.getAddress(), usdgAmt(500_000));
    await setBalance(equity, await lpPosition.getAddress(), (usdgAmt(500_000) * ethers.parseEther("1")) / price);
    const mid = Math.floor(Number((await lpPosition.slot0())[1]) / 60) * 60;
    await lpPosition.connect(lp).enter(mid - 6000, mid + 6000);
  });

  it(`prices ${TICKER} from Chainlink and sees the pool`, async function () {
    expect(await well.priceFresh()).to.equal(true);
    const unit = ethers.parseEther("1");
    const fair = await oracle.usdgValue(equity, unit);
    const spot = await position.spotUsdgValue(unit);
    console.log(`      oracle ${ethers.formatUnits(fair, 6)} USDG, pool ${ethers.formatUnits(spot, 6)} USDG`);
    expect(fair).to.be.gt(0);
    expect(spot).to.be.closeTo(fair, fair / 1000n);
  });

  it("sinks USDG and opens a concentrated range around the current tick", async function () {
    await usdg.connect(alice).approve(well, usdgAmt(10_000));
    await well.connect(alice).deposit(usdgAmt(10_000), alice.address);
    expect(await well.totalAssets()).to.equal(usdgAmt(10_000));

    const [, tick] = await position.slot0();
    const lower = (Math.floor(Number(tick) / 60) - 20) * 60;
    const upper = (Math.floor(Number(tick) / 60) + 20) * 60;
    await well.connect(keeper).rebalance(lower, upper, true, usdgAmt(5_000), "0x");

    expect(await position.liquidity()).to.be.gt(0);
    const held = await well.totalAssets();
    console.log(`      Held Value after rebalance ${ethers.formatUnits(held, 6)} USDG`);
    expect(held).to.be.closeTo(usdgAmt(10_000), usdgAmt(150));
  });

  it("earns swap fees from traders and sends 30% to the FeeRouter on harvest", async function () {
    await usdg.connect(trader).approve(swap, ethers.MaxUint256);
    await equity.connect(trader).approve(swap, ethers.MaxUint256);
    for (let i = 0; i < 3; i++) {
      await swap.connect(trader).swap(usdg, equity, usdgAmt(20_000), 0, trader.address, "0x");
      const bal = await equity.balanceOf(trader);
      await swap.connect(trader).swap(equity, usdg, bal, 0, trader.address, "0x");
    }

    await well.harvest();
    const grossU = await well.grossUsdgFees();
    const grossE = await well.grossEquityFees();
    console.log(`      gross fees: ${ethers.formatUnits(grossU, 6)} USDG + ${ethers.formatEther(grossE)} ${TICKER}`);
    expect(grossU + grossE).to.be.gt(0);
    expect(await usdg.balanceOf(feeRouter)).to.equal((grossU * 3000n) / 10000n);
  });

  it("redeems in kind and exits to USDG through the pool", async function () {
    const shares = await well.balanceOf(alice);
    const e0 = await equity.balanceOf(alice);
    const u0 = await usdg.balanceOf(alice);
    await well.connect(alice).redeemInKind(shares / 2n, alice.address, alice.address, 0, 0);
    expect(await equity.balanceOf(alice)).to.be.gt(e0);
    expect(await usdg.balanceOf(alice)).to.be.gt(u0);

    const max = await well.maxWithdraw(alice);
    const u1 = await usdg.balanceOf(alice);
    await well.connect(alice).withdraw(max / 2n, alice.address, alice.address);
    expect((await usdg.balanceOf(alice)) - u1).to.equal(max / 2n);
  });

  it("moves the range again and ends holding nothing in the position contract", async function () {
    const [, tick] = await position.slot0();
    const lower = (Math.floor(Number(tick) / 60) - 10) * 60;
    const upper = (Math.floor(Number(tick) / 60) + 10) * 60;
    await well.connect(keeper).rebalance(lower, upper, false, 0, "0x");
    expect(await position.tickLower()).to.equal(lower);
    expect(await usdg.balanceOf(position)).to.equal(0);
    expect(await equity.balanceOf(position)).to.equal(0);
  });
});
