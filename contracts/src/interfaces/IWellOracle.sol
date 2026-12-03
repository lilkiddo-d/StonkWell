// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Prices Equity Tokens in USDC base units from independent reference feeds.
interface IWellOracle {
    /// @notice False when the feed is stale, missing, or the sequencer is down or in its grace window.
    /// Never reverts, so ERC-4626 `max*` views can call it safely.
    function isFresh(address token) external view returns (bool);

    /// @notice USDC value of `amount` of `token`. Reverts unless `isFresh(token)`.
    function usdcValue(address token, uint256 amount) external view returns (uint256);

    /// @notice Amount of `token` worth `usdcAmount`. Reverts unless `isFresh(token)`.
    function fromUsdcValue(address token, uint256 usdcAmount) external view returns (uint256);
}
