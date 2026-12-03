const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { USDC, EQ, FEED, baseFixture } = require("./fixtures");

describe("WellOracle (extra coverage)", function () {
  describe("constructor", function () {
    it("rejects a zero USDC feed and a zero USDC max age", async function () {
      const ctx = await loadFixture(baseFixture);
      const F = await ethers.getContractFactory("WellOracle");
      await expect(F.deploy(ctx.admin.address, ctx.sequencer, ethers.ZeroAddress, 90_000, 6)).to.be.revertedWithCustomError(
        F,
        "InvalidFeed"
      );
      await expect(F.deploy(ctx.admin.address, ctx.sequencer, ctx.usdcFeed, 0, 6)).to.be.revertedWithCustomError(F, "InvalidFeed");
    });

    it("stores its configuration", async function () {
      const ctx = await loadFixture(baseFixture);
      expect(await ctx.oracle.usdcDecimals()).to.equal(6);
      expect(await ctx.oracle.usdcFeed()).to.equal(ctx.usdcFeed.target);
      expect(await ctx.oracle.usdcMaxAge()).to.equal(90_000);
      expect(await ctx.oracle.sequencerFeed()).to.equal(ctx.sequencer.target);
      expect(await ctx.oracle.SEQUENCER_GRACE()).to.equal(3600);
      const f = await ctx.oracle.feeds(ctx.amd.equity);
      expect(f.aggregator).to.equal(ctx.amd.feed.target);
      expect(f.maxAge).to.equal(3600);
      expect(f.scale).to.equal(10n ** 20n); // 18 + 8 - 6
    });
  });

  describe("setFeed", function () {
    it("rejects a zero maxAge", async function () {
      const ctx = await loadFixture(baseFixture);
      await expect(ctx.oracle.connect(ctx.admin).setFeed(ctx.amd.equity, ctx.amd.feed, 0)).to.be.revertedWithCustomError(
        ctx.oracle,
        "InvalidFeed"
      );
    });

    it("rejects token + feed decimals below USDC decimals", async function () {
      const ctx = await loadFixture(baseFixture);
      const token = await ethers.deployContract("MockERC20", ["Zero", "Z", 0]);
      const feed = await ethers.deployContract("MockAggregator", [5, 150_00000n]);
      await expect(ctx.oracle.connect(ctx.admin).setFeed(token, feed, 3600)).to.be.revertedWithCustomError(ctx.oracle, "InvalidFeed");
    });

    it("prices correctly when token + feed decimals exactly equal USDC decimals (scale 1)", async function () {
      const ctx = await loadFixture(baseFixture);
      const token = await ethers.deployContract("MockERC20", ["Zero", "Z", 0]);
      const feed = await ethers.deployContract("MockAggregator", [6, 150_000000n]);
      await expect(ctx.oracle.connect(ctx.admin).setFeed(token, feed, 3600))
        .to.emit(ctx.oracle, "FeedSet")
        .withArgs(token.target, feed.target, 3600);
      expect((await ctx.oracle.feeds(token)).scale).to.equal(1);
      expect(await ctx.oracle.usdcValue(token, 2)).to.equal(USDC(300));
      expect(await ctx.oracle.fromUsdcValue(token, USDC(300))).to.equal(2);
      expect(await ctx.oracle.fromUsdcValue(token, USDC(299))).to.equal(1); // rounds down
    });

    it("prices a 6-decimal token behind an 18-decimal feed", async function () {
      const ctx = await loadFixture(baseFixture);
      const token = await ethers.deployContract("MockERC20", ["Six", "SIX", 6]);
      const feed = await ethers.deployContract("MockAggregator", [18, ethers.parseUnits("42.5", 18)]);
      await ctx.oracle.connect(ctx.admin).setFeed(token, feed, 3600);
      expect(await ctx.oracle.usdcValue(token, USDC(2))).to.equal(USDC(85));
      expect(await ctx.oracle.fromUsdcValue(token, USDC(85))).to.equal(USDC(2));
    });

    it("can replace a feed", async function () {
      const ctx = await loadFixture(baseFixture);
      const feed = await ethers.deployContract("MockAggregator", [8, FEED(300)]);
      await ctx.oracle.connect(ctx.admin).setFeed(ctx.amd.equity, feed, 60);
      expect(await ctx.oracle.usdcValue(ctx.amd.equity, EQ(1))).to.equal(USDC(300));
      await time.increase(61);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
    });
  });

  describe("feed reads", function () {
    it("treats a reverting Equity Token feed as unpriced instead of reverting", async function () {
      const ctx = await loadFixture(baseFixture);
      // MockERC20 has decimals() but no latestRoundData(): every read reverts.
      const broken = await ethers.deployContract("MockERC20", ["Broken", "B", 8]);
      await ctx.oracle.connect(ctx.admin).setFeed(ctx.amd.equity, broken, 3600);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
      await expect(ctx.oracle.fromUsdcValue(ctx.amd.equity, USDC(1)))
        .to.be.revertedWithCustomError(ctx.oracle, "Unpriced")
        .withArgs(ctx.amd.equity.target);
    });

    it("treats a reverting USDC feed as unpriced", async function () {
      const ctx = await loadFixture(baseFixture);
      const broken = await ethers.deployContract("MockERC20", ["Broken", "B", 8]);
      const oracle = await ethers.deployContract("WellOracle", [ctx.admin.address, ethers.ZeroAddress, broken, 90_000, 6]);
      await oracle.connect(ctx.admin).setFeed(ctx.amd.equity, ctx.amd.feed, 3600);
      expect(await oracle.isFresh(ctx.amd.equity)).to.equal(false);
    });

    it("goes unpriced when the USDC feed is stale or non-positive", async function () {
      const ctx = await loadFixture(baseFixture);
      const now = await time.latest();
      await ctx.usdcFeed.set(FEED(1), now, now - 90_001);
      await ctx.amd.feed.setAnswer(FEED(150));
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
      await ctx.usdcFeed.setAnswer(-1);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
      await ctx.usdcFeed.setAnswer(FEED(1));
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(true);
    });

    it("rejects a negative answer, a zero updatedAt and a future updatedAt", async function () {
      const ctx = await loadFixture(baseFixture);
      const { feed, equity } = ctx.amd;
      const now = await time.latest();
      await feed.set(-FEED(150), now, now);
      expect(await ctx.oracle.isFresh(equity)).to.equal(false);
      await feed.set(FEED(150), now, 0);
      expect(await ctx.oracle.isFresh(equity)).to.equal(false);
      await feed.set(FEED(150), now, now + 1000);
      expect(await ctx.oracle.isFresh(equity)).to.equal(false);
    });

    it("accepts a price exactly maxAge old but not one second older", async function () {
      const ctx = await loadFixture(baseFixture);
      const { feed, equity } = ctx.amd;
      await feed.setAnswer(FEED(150));
      const updated = await time.latest();
      await time.increaseTo(updated + 3600);
      expect(await ctx.oracle.isFresh(equity)).to.equal(true);
      await time.increaseTo(updated + 3601);
      expect(await ctx.oracle.isFresh(equity)).to.equal(false);
    });
  });

  describe("sequencer", function () {
    it("treats a zero startedAt as down", async function () {
      const ctx = await loadFixture(baseFixture);
      const now = await time.latest();
      await ctx.sequencer.set(0, 0, now);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
    });

    it("treats a reverting sequencer feed as down", async function () {
      const ctx = await loadFixture(baseFixture);
      const broken = await ethers.deployContract("MockERC20", ["Broken", "B", 0]);
      await expect(ctx.oracle.connect(ctx.admin).setSequencerFeed(broken))
        .to.emit(ctx.oracle, "SequencerFeedSet")
        .withArgs(broken.target);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
    });

    it("requires strictly more than the grace period since the restart", async function () {
      const ctx = await loadFixture(baseFixture);
      await ctx.amd.feed.setAnswer(FEED(150));
      const next = (await time.latest()) + 1;
      await time.setNextBlockTimestamp(next);
      await ctx.sequencer.set(0, next - 3600, next - 3600);
      expect(await time.latest()).to.equal(next);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(false);
      await time.increase(1);
      expect(await ctx.oracle.isFresh(ctx.amd.equity)).to.equal(true);
    });

    it("only the owner sets the sequencer feed", async function () {
      const ctx = await loadFixture(baseFixture);
      await expect(ctx.oracle.connect(ctx.guardian).setSequencerFeed(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        ctx.oracle,
        "OwnableUnauthorizedAccount"
      );
    });
  });

  describe("corporate action flag", function () {
    it("makes usdcValue and fromUsdcValue revert, and blocks Well sinking", async function () {
      const ctx = await loadFixture(baseFixture);
      await ctx.amd.equity.setOraclePaused(true);
      await expect(ctx.oracle.usdcValue(ctx.amd.equity, EQ(1))).to.be.revertedWithCustomError(ctx.oracle, "Unpriced");
      await expect(ctx.oracle.fromUsdcValue(ctx.amd.equity, USDC(1))).to.be.revertedWithCustomError(ctx.oracle, "Unpriced");
      await ctx.usdc.connect(ctx.alice).approve(ctx.amd.well, USDC(1));
      await expect(ctx.amd.well.connect(ctx.alice).deposit(USDC(1), ctx.alice.address)).to.be.reverted;
    });

    it("ignores tokens that do not implement oraclePaused()", async function () {
      const ctx = await loadFixture(baseFixture);
      const token = await ethers.deployContract("MockERC20", ["Plain", "P", 18]);
      const feed = await ethers.deployContract("MockAggregator", [8, FEED(10)]);
      await ctx.oracle.connect(ctx.admin).setFeed(token, feed, 3600);
      expect(await ctx.oracle.isFresh(token)).to.equal(true);
      expect(await ctx.oracle.usdcValue(token, EQ(3))).to.equal(USDC(30));
    });
  });

  it("transfers ownership in two steps", async function () {
    const ctx = await loadFixture(baseFixture);
    await ctx.oracle.connect(ctx.admin).transferOwnership(ctx.bob.address);
    expect(await ctx.oracle.owner()).to.equal(ctx.admin.address);
    await expect(ctx.oracle.connect(ctx.carol).acceptOwnership()).to.be.revertedWithCustomError(
      ctx.oracle,
      "OwnableUnauthorizedAccount"
    );
    await ctx.oracle.connect(ctx.bob).acceptOwnership();
    expect(await ctx.oracle.owner()).to.equal(ctx.bob.address);
    await expect(ctx.oracle.connect(ctx.admin).setSequencerFeed(ethers.ZeroAddress)).to.be.revertedWithCustomError(
      ctx.oracle,
      "OwnableUnauthorizedAccount"
    );
  });
});
