// Fork test: buy-and-burn through a Montra launchpad pool on Elysium (USDC → native HYPE → token). $WELL isn't
// launched yet, so a live HYPE-paired Montra token (SPHYNX) stands in; every Montra pool uses the same LaunchHook,
// v4's dynamic-fee flag and tickSpacing 200, so this is the exact route $WELL will take.
// Run with: FORK=1 npx hardhat test test/fork/MontraRoute.fork.test.js   (PowerShell: $env:FORK="1"; npx hardhat test ...)
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const config = require("../../config/elysium.json");

const SPHYNX = "0xa0a47a01cf504ef39cff825788404b7454bd9453";
const HYPE = ethers.ZeroAddress;
const USDC = config.tokens.usdc.address;
// The PoolManager is the v4 singleton and holds every pool's USDC; on a fork it is the simplest USDC source.
const USDC_SOURCE = config.uniswap.poolManager;
const usdcAmt = (n) => ethers.parseUnits(String(n), 6);
const route = (path) => ethers.AbiCoder.defaultAbiCoder().encode(["address[]"], [path]);

describe("Buy-and-burn through a Montra launchpad pool on an Elysium fork", function () {
  let admin, guardian, keeper, usdc, token, swap, drawdown;
  const hypeUsdcKey = { currency0: HYPE, currency1: USDC, fee: config.uniswap.hypeUsdcPool.fee, tickSpacing: config.uniswap.hypeUsdcPool.tickSpacing, hooks: HYPE };
  const montraKey = { currency0: HYPE, currency1: SPHYNX, fee: config.wellPool.fee, tickSpacing: config.wellPool.tickSpacing, hooks: config.wellPool.hook };

  before(async function () {
    [admin, guardian, keeper] = await ethers.getSigners();
    usdc = await ethers.getContractAt("IERC20", USDC);
    token = await ethers.getContractAt("WellToken", SPHYNX); // ERC20Burnable-shaped ABI for balanceOf/totalSupply
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [USDC_SOURCE] });
    await network.provider.send("hardhat_setBalance", [USDC_SOURCE, "0x56BC75E2D63100000"]);
    await usdc.connect(await ethers.getSigner(USDC_SOURCE)).transfer(admin, usdcAmt(2_000));
    await network.provider.request({ method: "hardhat_stopImpersonatingAccount", params: [USDC_SOURCE] });

    swap = await ethers.deployContract("V4SwapAdapter", [admin.address, config.uniswap.poolManager, USDC]);
    await swap.setPool(hypeUsdcKey);
    drawdown = await ethers.deployContract("DrawdownRetire", [SPHYNX, swap, admin.address, guardian.address, keeper.address, 0, ethers.ZeroAddress]);
    await drawdown.setInputLimit(USDC, usdcAmt(1_000));
  });

  it("rejects the Montra pool until its hook is allowlisted", async function () {
    await expect(swap.setPool(montraKey)).to.be.revertedWithCustomError(swap, "InvalidPool");
    await swap.setHookAllowed(config.wellPool.hook, true);
    await swap.setPool(montraKey);
    const [, exists] = await swap.poolFor(HYPE, SPHYNX);
    expect(exists).to.equal(true);
  });

  it("swaps USDC into the Montra token through native HYPE and keeps nothing behind", async function () {
    await usdc.approve(swap, usdcAmt(100));
    const before = await token.balanceOf(admin);
    const out = await swap.swap.staticCall(USDC, SPHYNX, usdcAmt(100), 1n, admin.address, route([USDC, HYPE, SPHYNX]));
    await swap.swap(USDC, SPHYNX, usdcAmt(100), 1n, admin.address, route([USDC, HYPE, SPHYNX]));
    const got = (await token.balanceOf(admin)) - before;
    console.log(`      100 USDC → ${ethers.formatEther(got)} SPHYNX`);
    expect(got).to.equal(out);
    expect(got).to.be.gt(0n);
    expect(await ethers.provider.getBalance(swap)).to.equal(0n);
    expect(await usdc.balanceOf(swap)).to.equal(0n);
    expect(await token.balanceOf(swap)).to.equal(0n);
  });

  it("enforces minOut", async function () {
    await usdc.approve(swap, usdcAmt(10));
    await expect(swap.swap(USDC, SPHYNX, usdcAmt(10), ethers.MaxUint256 / 2n, admin.address, route([USDC, HYPE, SPHYNX])))
      .to.be.revertedWithCustomError(swap, "InsufficientOutput");
  });

  it("DrawdownRetire buys the token with USDC fees and retires it", async function () {
    await usdc.transfer(drawdown, usdcAmt(250));
    const path = route([USDC, HYPE, SPHYNX]);
    const quote = await drawdown.connect(keeper).drawdown.staticCall(USDC, usdcAmt(250), 1n, path);
    const minOut = (quote * 98n) / 100n;
    const supplyBefore = await token.totalSupply();
    await expect(drawdown.connect(keeper).drawdown(USDC, usdcAmt(250), minOut, path)).to.emit(drawdown, "Retired");
    const retired = await drawdown.totalRetired();
    const fell = supplyBefore - (await token.totalSupply());
    console.log(`      250 USDC → ${ethers.formatEther(retired)} SPHYNX retired (supply fell by ${ethers.formatEther(fell)})`);
    expect(retired).to.be.gte(minOut);
    expect(await token.balanceOf(drawdown)).to.equal(0n);
    expect(await usdc.balanceOf(drawdown)).to.equal(0n);
    expect(fell).to.be.gte(retired);
  });

  it("blocks the route again once the hook is revoked", async function () {
    await swap.setHookAllowed(config.wellPool.hook, false);
    await usdc.approve(swap, usdcAmt(10));
    await expect(swap.swap(USDC, SPHYNX, usdcAmt(10), 1n, admin.address, route([USDC, HYPE, SPHYNX])))
      .to.be.revertedWithCustomError(swap, "InvalidRoute");
  });
});
