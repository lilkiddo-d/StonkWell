// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IWellOracle} from "./interfaces/IWellOracle.sol";
import {IWellPosition} from "./interfaces/IWellPosition.sol";
import {ISwapAdapter} from "./interfaces/ISwapAdapter.sol";

/// @title Well
/// @notice ERC-4626 Well for a single Equity Token / USDC Uniswap v4 pool. Users sink USDC and
///         receive Well shares; the keeper places idle balances into a concentrated range, and
///         swap fees compound for shareholders after the protocol share goes to the FeeRouter.
/// @dev Pausing blocks sinking and rebalancing only. `redeemInKind` never needs a price and
///      stays open while paused or while the oracle is stale.
contract Well is ERC4626, AccessControl, Pausable, ReentrancyGuard {
    /// @notice Release of the Stonkwell contracts this deployment was built from.
    string public constant VERSION = "2.0.0";

    using SafeERC20 for IERC20;

    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant KEEPER_ROLE = keccak256("KEEPER_ROLE");

    uint16 public constant MAX_PROTOCOL_SHARE_BPS = 3_000;
    uint16 public constant MAX_SWAP_LOSS_BPS = 300;
    uint16 public constant MAX_POOL_DEVIATION_BPS = 500;
    uint16 private constant BPS = 10_000;

    IERC20 public immutable equityToken;
    IWellPosition public immutable position;
    IWellOracle public immutable oracle;
    ISwapAdapter public immutable swapAdapter;
    address public immutable feeRouter;
    uint256 private immutable equityUnit;

    uint256 public heldValueCap;
    uint16 public protocolShareBps = 3_000;
    uint16 public maxPoolDeviationBps = 200;
    uint16 public maxSwapLossBps = 100;

    uint256 public grossEquityFees;
    uint256 public grossUsdcFees;

    event FeesHarvested(uint256 equityFees, uint256 usdcFees, uint256 protocolEquity, uint256 protocolUsdc);
    event Rebalanced(int24 tickLower, int24 tickUpper, uint128 liquidity);
    event RedeemedInKind(
        address indexed caller,
        address indexed receiver,
        address indexed owner,
        uint256 shares,
        uint256 equityAmount,
        uint256 usdcAmount
    );
    event HeldValueCapSet(uint256 cap);
    event ProtocolShareSet(uint16 bps);
    event RiskLimitsSet(uint16 maxPoolDeviationBps, uint16 maxSwapLossBps);

    error InvalidConfig();
    error PoolDeviation(uint256 spotValue, uint256 oracleValue);
    error SwapLoss(uint256 received, uint256 minimum);
    error Slippage();

    struct Config {
        IERC20 usdc;
        IERC20 equityToken;
        IWellPosition position;
        IWellOracle oracle;
        ISwapAdapter swapAdapter;
        address feeRouter;
        address admin;
        address guardian;
        address keeper;
        uint256 heldValueCap;
    }

    constructor(Config memory c, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(c.usdc)
    {
        if (
            address(c.equityToken) == address(0) || address(c.position) == address(0)
                || address(c.oracle) == address(0) || address(c.swapAdapter) == address(0)
                || c.feeRouter == address(0) || c.admin == address(0) || c.guardian == address(0)
                || c.keeper == address(0) || c.guardian == c.admin
        ) revert InvalidConfig();
        equityToken = c.equityToken;
        position = c.position;
        oracle = c.oracle;
        swapAdapter = c.swapAdapter;
        feeRouter = c.feeRouter;
        equityUnit = 10 ** IERC20Metadata(address(c.equityToken)).decimals();
        heldValueCap = c.heldValueCap;
        _grantRole(DEFAULT_ADMIN_ROLE, c.admin);
        _grantRole(GUARDIAN_ROLE, c.guardian);
        _grantRole(KEEPER_ROLE, c.keeper);
    }

    // ---------------------------------------------------------------- accounting

    function totalAssets() public view override returns (uint256) {
        (uint256 e, uint256 u) = holdings();
        return u + (e == 0 ? 0 : oracle.usdcValue(address(equityToken), e));
    }

    /// @notice Equity Token and USDC backing all shares: idle balances plus the range's principal.
    function holdings() public view returns (uint256 equityAmount, uint256 usdcAmount) {
        (equityAmount, usdcAmount) = position.balances();
        equityAmount += equityToken.balanceOf(address(this));
        usdcAmount += IERC20(asset()).balanceOf(address(this));
    }

    function priceFresh() public view returns (bool) {
        return oracle.isFresh(address(equityToken));
    }

    function maxDeposit(address) public view override returns (uint256) {
        if (paused() || !priceFresh()) return 0;
        uint256 held = totalAssets();
        return heldValueCap > held ? heldValueCap - held : 0;
    }

    function maxMint(address receiver) public view override returns (uint256) {
        uint256 assets = maxDeposit(receiver);
        return assets == 0 ? 0 : _convertToShares(assets, Math.Rounding.Floor);
    }

    function maxWithdraw(address owner) public view override returns (uint256) {
        return priceFresh() ? super.maxWithdraw(owner) : 0;
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        return priceFresh() ? super.maxRedeem(owner) : 0;
    }

    // ---------------------------------------------------------------- sinking and exits

    function deposit(uint256 assets, address receiver)
        public
        override
        nonReentrant
        whenNotPaused
        returns (uint256)
    {
        _harvest();
        _checkPool();
        return super.deposit(assets, receiver);
    }

    function mint(uint256 shares, address receiver)
        public
        override
        nonReentrant
        whenNotPaused
        returns (uint256)
    {
        _harvest();
        _checkPool();
        return super.mint(shares, receiver);
    }

    /// @notice Exits to exactly `assets` USDC. Any loss from selling Equity Token to raise the USDC is
    ///         paid in extra shares, so `previewWithdraw` is a lower bound on the shares burned.
    function withdraw(uint256 assets, address receiver, address owner)
        public
        override
        nonReentrant
        returns (uint256 shares)
    {
        _harvest();
        _checkPool();
        uint256 maxAssets = maxWithdraw(owner);
        if (assets > maxAssets) revert ERC4626ExceededMaxWithdraw(owner, assets, maxAssets);
        uint256 valueBefore = totalAssets();
        uint256 supply = totalSupply();
        uint256 loss = _raiseUsdc(assets);
        shares = Math.mulDiv(assets + loss, supply + 10 ** _decimalsOffset(), valueBefore + 1, Math.Rounding.Ceil);
        _withdraw(_msgSender(), receiver, owner, assets, shares);
    }

    /// @notice Burns exactly `shares` for USDC. Any loss from selling Equity Token to raise the USDC is
    ///         deducted from the payout, so `previewRedeem` is an upper bound on the USDC received.
    function redeem(uint256 shares, address receiver, address owner)
        public
        override
        nonReentrant
        returns (uint256 assets)
    {
        _harvest();
        _checkPool();
        uint256 maxShares = maxRedeem(owner);
        if (shares > maxShares) revert ERC4626ExceededMaxRedeem(owner, shares, maxShares);
        uint256 gross = previewRedeem(shares);
        assets = gross - _raiseUsdc(gross);
        _withdraw(_msgSender(), receiver, owner, assets, shares);
    }

    /// @notice Burns shares for their pro-rata Equity Token and USDC without any swap or price check.
    function redeemInKind(
        uint256 shares,
        address receiver,
        address owner,
        uint256 minEquity,
        uint256 minUsdc
    ) external nonReentrant returns (uint256 equityOut, uint256 usdcOut) {
        if (shares == 0) revert InvalidConfig();
        if (msg.sender != owner) _spendAllowance(owner, msg.sender, shares);
        _harvest();
        IERC20 usdc = IERC20(asset());
        uint256 supply = totalSupply();
        equityOut = Math.mulDiv(equityToken.balanceOf(address(this)), shares, supply);
        usdcOut = Math.mulDiv(usdc.balanceOf(address(this)), shares, supply);
        _burn(owner, shares);
        (uint256 pe, uint256 pu) = position.withdrawPortion(shares, supply);
        equityOut += pe;
        usdcOut += pu;
        if (equityOut < minEquity || usdcOut < minUsdc) revert Slippage();
        equityToken.safeTransfer(receiver, equityOut);
        usdc.safeTransfer(receiver, usdcOut);
        emit RedeemedInKind(msg.sender, receiver, owner, shares, equityOut, usdcOut);
    }

    /// @dev Tops the Well's USDC balance up to `target`: pulls enough of the range to cover the gap
    ///      after the worst allowed swap loss, then sells Equity Token. Returns the drop in Held Value
    ///      this caused, which the exiting holder pays.
    function _raiseUsdc(uint256 target) private returns (uint256 loss) {
        IERC20 usdc = IERC20(asset());
        uint256 held = usdc.balanceOf(address(this));
        if (held >= target) return 0;
        uint256 valueBefore = totalAssets();
        _pullUsdc(usdc, target, held);
        uint256 valueAfter = totalAssets();
        loss = valueBefore > valueAfter ? valueBefore - valueAfter : 0;
    }

    function _pullUsdc(IERC20 usdc, uint256 target, uint256 held) private {
        (uint256 pe, uint256 pu) = position.balances();
        uint256 positionValue = pu + oracle.usdcValue(address(equityToken), pe);
        if (positionValue != 0) {
            uint256 needed = Math.mulDiv(target - held, BPS, BPS - maxSwapLossBps, Math.Rounding.Ceil);
            position.withdrawPortion(Math.min(needed, positionValue), positionValue);
        }
        held = usdc.balanceOf(address(this));
        if (held >= target) return;
        uint256 toSell = Math.min(
            equityToken.balanceOf(address(this)),
            oracle.fromUsdcValue(
                address(equityToken), Math.mulDiv(target - held, BPS, BPS - maxSwapLossBps, Math.Rounding.Ceil)
            ) + 1
        );
        if (toSell != 0) _swapChecked(equityToken, usdc, toSell, "");
    }

    // ---------------------------------------------------------------- keeper

    /// @notice Moves the whole range to `[tickLower, tickUpper]`, optionally swapping first so the
    ///         idle balances match the new range's ratio.
    function rebalance(
        int24 tickLower,
        int24 tickUpper,
        bool sellUsdc,
        uint256 swapAmount,
        bytes calldata route
    ) external onlyRole(KEEPER_ROLE) whenNotPaused nonReentrant {
        _harvest();
        _checkPool();
        position.exitAll();
        IERC20 usdc = IERC20(asset());
        if (swapAmount != 0) {
            if (sellUsdc) _swapChecked(usdc, equityToken, swapAmount, route);
            else _swapChecked(equityToken, usdc, swapAmount, route);
        }
        equityToken.safeTransfer(address(position), equityToken.balanceOf(address(this)));
        usdc.safeTransfer(address(position), usdc.balanceOf(address(this)));
        uint128 liquidity = position.enter(tickLower, tickUpper);
        emit Rebalanced(tickLower, tickUpper, liquidity);
    }

    /// @notice Collects swap fees; the protocol share leaves for the FeeRouter and the rest compounds.
    function harvest() external nonReentrant {
        _harvest();
    }

    function _harvest() private {
        (uint256 fe, uint256 fu) = position.collectFees();
        if (fe == 0 && fu == 0) return;
        grossEquityFees += fe;
        grossUsdcFees += fu;
        uint256 pe = Math.mulDiv(fe, protocolShareBps, BPS);
        uint256 pu = Math.mulDiv(fu, protocolShareBps, BPS);
        if (pe != 0) equityToken.safeTransfer(feeRouter, pe);
        if (pu != 0) IERC20(asset()).safeTransfer(feeRouter, pu);
        emit FeesHarvested(fe, fu, pe, pu);
    }

    function _checkPool() private view {
        uint256 fair = oracle.usdcValue(address(equityToken), equityUnit);
        uint256 spot = position.spotUsdcValue(equityUnit);
        uint256 diff = spot > fair ? spot - fair : fair - spot;
        if (diff * BPS > fair * maxPoolDeviationBps) revert PoolDeviation(spot, fair);
    }

    function _swapChecked(IERC20 tokenIn, IERC20 tokenOut, uint256 amountIn, bytes memory route)
        private
        returns (uint256 amountOut)
    {
        uint256 minOut = _fromUsdc(
            tokenOut, Math.mulDiv(_toUsdc(tokenIn, amountIn), BPS - maxSwapLossBps, BPS)
        );
        uint256 before = tokenOut.balanceOf(address(this));
        tokenIn.forceApprove(address(swapAdapter), amountIn);
        swapAdapter.swap(address(tokenIn), address(tokenOut), amountIn, minOut, address(this), route);
        tokenIn.forceApprove(address(swapAdapter), 0);
        amountOut = tokenOut.balanceOf(address(this)) - before;
        if (amountOut < minOut) revert SwapLoss(amountOut, minOut);
    }

    function _toUsdc(IERC20 token, uint256 amount) private view returns (uint256) {
        return address(token) == asset() ? amount : oracle.usdcValue(address(token), amount);
    }

    function _fromUsdc(IERC20 token, uint256 usdcAmount) private view returns (uint256) {
        return address(token) == asset() ? usdcAmount : oracle.fromUsdcValue(address(token), usdcAmount);
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    // ---------------------------------------------------------------- governance

    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    function lowerHeldValueCap(uint256 cap) external onlyRole(GUARDIAN_ROLE) {
        if (cap > heldValueCap) revert InvalidConfig();
        heldValueCap = cap;
        emit HeldValueCapSet(cap);
    }

    function setHeldValueCap(uint256 cap) external onlyRole(DEFAULT_ADMIN_ROLE) {
        heldValueCap = cap;
        emit HeldValueCapSet(cap);
    }

    function setProtocolShareBps(uint16 bps) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (bps > MAX_PROTOCOL_SHARE_BPS) revert InvalidConfig();
        _harvest();
        protocolShareBps = bps;
        emit ProtocolShareSet(bps);
    }

    function setRiskLimits(uint16 poolDeviationBps, uint16 swapLossBps)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (
            poolDeviationBps == 0 || poolDeviationBps > MAX_POOL_DEVIATION_BPS || swapLossBps == 0
                || swapLossBps > MAX_SWAP_LOSS_BPS
        ) revert InvalidConfig();
        maxPoolDeviationBps = poolDeviationBps;
        maxSwapLossBps = swapLossBps;
        emit RiskLimitsSet(poolDeviationBps, swapLossBps);
    }
}
