const { expect } = require("chai");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { USDC, EQ, rate, baseFixture, sink } = require("./fixtures");

describe("Well", function () {
  it("mints shares when USDC is sunk and reports Held Value", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));
    expect(await well.totalAssets()).to.equal(USDC(10_000));
    expect(await well.convertToAssets(await well.balanceOf(ctx.alice))).to.be.closeTo(USDC(10_000), 1n);
  });

  it("enforces the Held Value cap", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await well.connect(ctx.admin).setHeldValueCap(USDC(5_000));
    await ctx.usdc.connect(ctx.alice).approve(well, USDC(6_000));
    await expect(well.connect(ctx.alice).deposit(USDC(6_000), ctx.alice.address)).to.be.revertedWithCustomError(
      well,
      "ERC4626ExceededMaxDeposit"
    );
  });

  it("closes sinking when the Equity Token price is stale, but in-kind exits still work", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(1_000));
    await time.increase(3601);

    expect(await well.priceFresh()).to.equal(false);
    expect(await well.maxDeposit(ctx.alice)).to.equal(0);
    expect(await well.maxRedeem(ctx.alice)).to.equal(0);
    await ctx.usdc.connect(ctx.alice).approve(well, USDC(1));
    await expect(well.connect(ctx.alice).deposit(USDC(1), ctx.alice.address)).to.be.reverted;

    const shares = await well.balanceOf(ctx.alice);
    const before = await ctx.usdc.balanceOf(ctx.alice);
    await well.connect(ctx.alice).redeemInKind(shares, ctx.alice.address, ctx.alice.address, 0, 0);
    expect((await ctx.usdc.balanceOf(ctx.alice)) - before).to.be.closeTo(USDC(1_000), 1n);
  });

  it("rejects sinking when the pool price strays from Chainlink", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well, position } = ctx.amd;
    await position.setSpot(USDC(160));
    await ctx.usdc.connect(ctx.alice).approve(well, USDC(100));
    await expect(well.connect(ctx.alice).deposit(USDC(100), ctx.alice.address)).to.be.revertedWithCustomError(
      well,
      "PoolDeviation"
    );
  });

  it("lets only the keeper rebalance, checking the swap against the oracle", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well, position, equity } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));

    await expect(well.connect(ctx.alice).rebalance(-600, 600, true, USDC(5_000), "0x")).to.be.reverted;
    await well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(5_000), "0x");

    expect(await ctx.usdc.balanceOf(position)).to.equal(USDC(5_000));
    expect(await equity.balanceOf(position)).to.be.closeTo(EQ(5_000 / 150), EQ(0.0001));
    expect(await well.totalAssets()).to.be.closeTo(USDC(10_000), USDC(0.01));

    await ctx.swap.setRate(ctx.usdc, equity, ((10n ** 18n) * 10n ** 18n) / USDC(160));
    await expect(well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(1_000), "0x")).to.be.reverted;
  });

  it("splits harvested fees 70% to depositors and 30% to the FeeRouter", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well, position, equity } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));
    await well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(5_000), "0x");

    await position.accrueFees(EQ(1), USDC(100));
    const before = await well.totalAssets();
    await well.harvest();

    expect(await equity.balanceOf(ctx.feeRouter)).to.equal(EQ(0.3));
    expect(await ctx.usdc.balanceOf(ctx.feeRouter)).to.equal(USDC(30));
    expect((await well.totalAssets()) - before).to.be.closeTo(USDC(175), 1n);
    expect(await well.grossUsdcFees()).to.equal(USDC(100));
  });

  it("raises USDC from the range for a USDC exit", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));
    await well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(5_000), "0x");

    const before = await ctx.usdc.balanceOf(ctx.alice);
    await well.connect(ctx.alice).withdraw(USDC(3_000), ctx.alice.address, ctx.alice.address);
    expect((await ctx.usdc.balanceOf(ctx.alice)) - before).to.equal(USDC(3_000));
    expect(await well.totalAssets()).to.be.closeTo(USDC(7_000), USDC(0.01));
  });

  it("covers a USDC exit when compounded fees already sit idle in the Well", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well, position } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));
    await well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(5_000), "0x");
    await position.accrueFees(0, USDC(500));
    await well.harvest();
    expect(await ctx.usdc.balanceOf(well)).to.equal(USDC(350));

    const max = await well.maxWithdraw(ctx.alice);
    const before = await ctx.usdc.balanceOf(ctx.alice);
    await well.connect(ctx.alice).withdraw(max / 2n, ctx.alice.address, ctx.alice.address);
    expect((await ctx.usdc.balanceOf(ctx.alice)) - before).to.equal(max / 2n);
  });

  it("charges the swap loss of a USDC exit to the exiting holder, not the ones who stay", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well, equity } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(10_000));
    await sink(ctx, well, ctx.bob, USDC(10_000));
    await well.connect(ctx.keeper).rebalance(-600, 600, true, USDC(10_000), "0x");
    await ctx.swap.setRate(equity, ctx.usdc, rate(150 * 0.995, 18, 6));

    const bobValue = async () => well.convertToAssets(await well.balanceOf(ctx.bob));
    const bobBefore = await bobValue();

    const sharesBefore = await well.balanceOf(ctx.alice);
    const preview = await well.previewWithdraw(USDC(8_000));
    await well.connect(ctx.alice).withdraw(USDC(8_000), ctx.alice.address, ctx.alice.address);
    expect(sharesBefore - (await well.balanceOf(ctx.alice))).to.be.gt(preview);
    expect(await bobValue()).to.be.closeTo(bobBefore, 2n);

    const rest = await well.balanceOf(ctx.alice);
    const expected = await well.previewRedeem(rest);
    const usdcBefore = await ctx.usdc.balanceOf(ctx.alice);
    await well.connect(ctx.alice).redeem(rest, ctx.alice.address, ctx.alice.address);
    const received = (await ctx.usdc.balanceOf(ctx.alice)) - usdcBefore;
    expect(received).to.be.lt(expected);
    expect(received).to.be.gt((expected * 99n) / 100n);
    expect(await bobValue()).to.be.closeTo(bobBefore, 2n);
  });

  it("pauses sinking via the guardian while exits stay open; only the admin unpauses", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await sink(ctx, well, ctx.alice, USDC(1_000));
    await well.connect(ctx.guardian).pause();

    await ctx.usdc.connect(ctx.alice).approve(well, USDC(1));
    await expect(well.connect(ctx.alice).deposit(USDC(1), ctx.alice.address)).to.be.revertedWithCustomError(
      well,
      "EnforcedPause"
    );
    await well.connect(ctx.alice).redeem(await well.balanceOf(ctx.alice) / 2n, ctx.alice.address, ctx.alice.address);

    await expect(well.connect(ctx.guardian).unpause()).to.be.reverted;
    await well.connect(ctx.admin).unpause();
  });

  it("caps the protocol share at 30% and lets the guardian only lower caps", async function () {
    const ctx = await loadFixture(baseFixture);
    const { well } = ctx.amd;
    await expect(well.connect(ctx.admin).setProtocolShareBps(3001)).to.be.revertedWithCustomError(well, "InvalidConfig");
    await expect(well.connect(ctx.guardian).lowerHeldValueCap(USDC(2_000_000))).to.be.revertedWithCustomError(
      well,
      "InvalidConfig"
    );
    await well.connect(ctx.guardian).lowerHeldValueCap(USDC(10));
    expect(await well.heldValueCap()).to.equal(USDC(10));
  });
});
