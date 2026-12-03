// Offline unit tests for the keeper's pure logic: tick math, rebalance planning, routes, revert decoding.
// Run: npm test   (no node or RPC needed; needs contracts/artifacts for the ABIs)
const assert = require("assert/strict");
const { ethers } = require("ethers");
const v4 = require("../src/v4math");
const { planRebalance } = require("../src/plan");
const { buildRoute } = require("../src/routes");
const { reason } = require("../src/chain");
const abis = require("../src/abis");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS ${name}`);
  } catch (e) {
    console.log(`  FAIL ${name}\n       ${e.message}`);
    process.exitCode = 1;
  }
}

const CFG = { halfWidthTicks: 1200, edgeThresholdPct: 15, minSwapUsdc: "5", minIdleUsdc: "10", maxIdlePct: 25 };
const E18 = 10n ** 18n;
const usdc = (n) => ethers.parseUnits(String(n), 6);

/// Pool state for an Equity Token at `price` USDC, as the v4 pool would store it.
function pool(price, equityIsToken0) {
  const raw = equityIsToken0 ? (price * 1e6) / 1e18 : 1e18 / (price * 1e6);
  const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(raw) * 2 ** 96));
  return { sqrtPriceX96, poolTick: v4.tickFromPrice(raw), fair: usdc(price) };
}

function base(price, equityIsToken0, over = {}) {
  const pl = pool(price, equityIsToken0);
  return {
    cfg: CFG,
    fair: pl.fair,
    equityUnit: E18,
    equityIsToken0,
    spacing: 60,
    sqrtPriceX96: pl.sqrtPriceX96,
    poolTick: pl.poolTick,
    liquidity: 0n,
    lower: 0,
    upper: 0,
    heldE: 0n,
    heldU: 0n,
    idleE: 0n,
    idleU: 0n,
    ...over,
  };
}

const near = (a, b, tolBps) => {
  const d = a > b ? a - b : b - a;
  return d * 10_000n <= b * BigInt(tolBps);
};

console.log("v4math");
test("tickFromPrice(1) = 0 and sign follows price", () => {
  assert.equal(v4.tickFromPrice(1), 0);
  assert.ok(v4.tickFromPrice(1.01) > 0 && v4.tickFromPrice(0.99) < 0);
});
test("rangeAround snaps outward to the spacing", () => {
  const r = v4.rangeAround(123, 1200, 60);
  assert.ok(r.lower % 60 === 0);
  assert.ok(r.upper % 60 === 0);
  assert.ok(r.lower <= 123 - 1200 && r.upper >= 123 + 1200);
  assert.deepEqual(v4.rangeAround(-123, 1200, 60), { lower: -1380, upper: 1080 });
});
test("range centred on price holds about half its value in each token", () => {
  const r = v4.rangeAround(0, 1200, 60);
  assert.ok(Math.abs(v4.token1ValueShare(1, r.lower, r.upper) - 0.5) < 0.01);
  assert.equal(v4.token1ValueShare(v4.sqrtFromX96(2n ** 96n), 60, 120), 0);
  assert.equal(v4.token1ValueShare(v4.sqrtFromX96(2n ** 96n), -120, -60), 1);
});

console.log("planRebalance");
for (const equityIsToken0 of [false, true]) {
  const side = equityIsToken0 ? "equity=token0" : "equity=token1";
  test(`${side}: no range + idle USDC -> place range, sell about half the USDC`, () => {
    const p = planRebalance(base(778.25, equityIsToken0, { heldU: usdc(10_000), idleU: usdc(10_000) }));
    assert.equal(p.action, "rebalance");
    assert.equal(p.why, "no active range");
    assert.equal(p.sellUsdc, true);
    assert.ok(near(p.amount, usdc(5_000), 200), `amount ${p.amount}`);
    assert.ok(p.target.lower <= p.status.oracleTick && p.status.oracleTick < p.target.upper);
  });
  test(`${side}: no range + equity only -> sell about half the equity`, () => {
    const heldE = ethers.parseEther("10");
    const p = planRebalance(base(224.41, equityIsToken0, { heldE, idleE: heldE }));
    assert.equal(p.action, "rebalance");
    assert.equal(p.sellUsdc, false);
    assert.ok(near(p.amount, ethers.parseEther("5"), 200), `amount ${p.amount}`);
  });
  test(`${side}: centred range -> nothing to do`, () => {
    const b = base(336.31, equityIsToken0);
    const r = v4.rangeAround(b.poolTick, 1200, 60);
    const p = planRebalance({ ...b, liquidity: 1n, lower: r.lower, upper: r.upper, heldU: usdc(5000), heldE: ethers.parseEther("15") });
    assert.equal(p.action, "none");
  });
  test(`${side}: price moved 20% -> out of range, new range around the oracle`, () => {
    const old = base(100, equityIsToken0);
    const r = v4.rangeAround(old.poolTick, 1200, 60);
    const now = base(120, equityIsToken0);
    const p = planRebalance({ ...now, liquidity: 1n, lower: r.lower, upper: r.upper, heldU: usdc(5000), heldE: ethers.parseEther("40") });
    assert.equal(p.action, "rebalance");
    assert.equal(p.why, "pool tick out of range");
    assert.ok(p.target.lower <= now.poolTick && now.poolTick < p.target.upper);
  });
  test(`${side}: price moved 10% -> near edge triggers`, () => {
    const old = base(100, equityIsToken0);
    const r = v4.rangeAround(old.poolTick, 1200, 60);
    const now = base(110, equityIsToken0);
    const p = planRebalance({ ...now, liquidity: 1n, lower: r.lower, upper: r.upper, heldU: usdc(5000), heldE: ethers.parseEther("50") });
    assert.equal(p.action, "rebalance");
    assert.equal(p.why, "pool tick near range edge");
  });
}
test("pool at edge but oracle centred on the current range -> skip, not a pointless rebalance", () => {
  const b = base(100, false);
  const r = v4.rangeAround(b.poolTick, 1200, 60);
  const p = planRebalance({ ...b, poolTick: r.upper - 10, liquidity: 1n, lower: r.lower, upper: r.upper, heldU: usdc(5000), heldE: ethers.parseEther("50") });
  assert.equal(p.action, "skip");
});
test("large idle balance in an otherwise healthy range -> rebalance to deploy it", () => {
  const b = base(100, false);
  const r = v4.rangeAround(b.poolTick, 1200, 60);
  const p = planRebalance({ ...b, liquidity: 1n, lower: r.lower, upper: r.upper, heldU: usdc(8000), heldE: ethers.parseEther("20"), idleU: usdc(4000) });
  assert.equal(p.action, "rebalance");
  assert.equal(p.why, "idle balance above maxIdlePct");
});
test("tiny imbalance below minSwapUsdc -> no swap", () => {
  const p = planRebalance(base(100, false, { heldU: usdc(10), heldE: ethers.parseEther("0.1"), idleU: usdc(10), cfg: { ...CFG, minSwapUsdc: "50" } }));
  assert.equal(p.action, "rebalance");
  assert.equal(p.amount, 0n);
});
test("dust with no range -> nothing", () => {
  assert.equal(planRebalance(base(100, false, { heldU: usdc(1), idleU: usdc(1) })).action, "none");
});

console.log("routes");
const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const META = "0x2222222222222222222222222222222222222222";
const WELL = "0x1111111111111111111111111111111111111111";
const ctx = { dep: { usdc: USDC, wellToken: WELL, wells: { META: { equityToken: META } } } };
const decode = (r) => ethers.AbiCoder.defaultAbiCoder().decode(["address[]"], r)[0].map(String);
test("default route for USDC collapses IN/USDC: USDC -> HYPE -> WELL", () => {
  const { route, path } = buildRoute(ctx, ["IN", "USDC", "HYPE", "WELL"], USDC, WELL);
  assert.deepEqual(path, [ethers.getAddress(USDC), ethers.ZeroAddress, WELL]);
  assert.deepEqual(decode(route), path);
});
test("default route for an Equity Token: META -> USDC -> HYPE -> WELL", () => {
  const { path } = buildRoute(ctx, ["IN", "USDC", "HYPE", "WELL"], META, WELL);
  assert.deepEqual(path, [ethers.getAddress(META), ethers.getAddress(USDC), ethers.ZeroAddress, WELL]);
});
test('"default" and [] mean the adapter default path (0x)', () => {
  assert.equal(buildRoute(ctx, "default", USDC, WELL).route, "0x");
  assert.equal(buildRoute(ctx, [], USDC, WELL).route, "0x");
});
test("a route that does not end at WELL is rejected", () => {
  assert.throws(() => buildRoute(ctx, ["IN", "HYPE"], USDC, WELL));
  assert.throws(() => buildRoute(ctx, ["IN", "NOPE", "WELL"], USDC, WELL));
});

console.log("revert decoding");
test("custom errors decode by name, including nested ones", () => {
  const dd = new ethers.Interface(abis.DrawdownRetire);
  assert.equal(reason({ data: dd.encodeErrorResult("TooSoon", []) }), "TooSoon()");
  const ad = new ethers.Interface(abis.V4SwapAdapter);
  assert.equal(reason({ error: { data: ad.encodeErrorResult("InvalidRoute", []) } }), "InvalidRoute()");
  const well = new ethers.Interface(abis.Well);
  assert.equal(reason({ data: well.encodeErrorResult("SwapLoss", [1, 2]) }), "SwapLoss(1, 2)");
});

console.log(process.exitCode ? "\nunit tests FAILED" : `\nall ${passed} unit tests passed`);
