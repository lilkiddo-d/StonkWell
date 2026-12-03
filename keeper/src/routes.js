// Swap routes from config. A route is a list of hops; each hop is an address or a name:
//   "IN"          the token being sold
//   "USDC"        deployment usdc
//   "HYPE"/"NATIVE" native HYPE, address(0) in Uniswap v4
//   "WELL"        deployment wellToken
//   "<TICKER>"    that Well's Equity Token, e.g. "META"
// Consecutive duplicates collapse, so ["IN","USDC","HYPE","WELL"] for USDC itself is USDC -> HYPE -> WELL.
// An empty list (or the string "default") encodes as "0x": the swap adapter's own default path.
// Otherwise the route is abi.encode(address[] path), the format V4SwapAdapter.swap decodes.
const { ethers } = require("ethers");

function resolveHop(ctx, hop, tokenIn) {
  if (ethers.isAddress(hop)) return ethers.getAddress(hop);
  const name = String(hop).toUpperCase();
  if (name === "IN") {
    if (!tokenIn) throw new Error(`route hop "IN" needs a token being sold`);
    return tokenIn;
  }
  if (name === "USDC") return ethers.getAddress(ctx.dep.usdc);
  if (name === "HYPE" || name === "NATIVE") return ethers.ZeroAddress;
  if (name === "WELL") return ethers.getAddress(ctx.dep.wellToken);
  const well = ctx.dep.wells && ctx.dep.wells[name];
  if (well) return ethers.getAddress(well.equityToken);
  throw new Error(`unknown route hop "${hop}"`);
}

/// Returns { route, path } where route is the bytes argument to pass on-chain.
function buildRoute(ctx, spec, tokenIn, tokenOut) {
  if (!spec || spec === "default" || (Array.isArray(spec) && spec.length === 0)) return { route: "0x", path: null };
  if (!Array.isArray(spec)) throw new Error(`route must be an array of hops or "default"`);
  const path = [];
  for (const hop of spec) {
    const a = resolveHop(ctx, hop, tokenIn);
    if (path.length === 0 || path[path.length - 1] !== a) path.push(a);
  }
  if (tokenIn && path[0] !== ethers.getAddress(tokenIn)) throw new Error(`route must start at the token sold (${tokenIn})`);
  if (tokenOut && path[path.length - 1] !== ethers.getAddress(tokenOut)) throw new Error(`route must end at ${tokenOut}`);
  if (path.length < 2) throw new Error("route needs at least two hops");
  return { route: ethers.AbiCoder.defaultAbiCoder().encode(["address[]"], [path]), path };
}

function encodeRoute(ctx, spec, tokenIn, tokenOut) {
  return buildRoute(ctx, spec, tokenIn, tokenOut).route;
}

module.exports = { buildRoute, encodeRoute };
