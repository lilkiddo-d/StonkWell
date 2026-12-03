// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IWellOracle} from "./interfaces/IWellOracle.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";

/// @title WellOracle
/// @notice Price-feed pricing for Equity Tokens in USDC units, from AggregatorV3-compatible feeds. Each Equity Token feed quotes USD and is
///         converted through the USDC / USD feed, so a USDC depeg is priced rather than ignored.
///         Owner should be the timelock.
contract WellOracle is IWellOracle, Ownable2Step {
    /// @notice Release of the Stonkwell contracts this deployment was built from.
    string public constant VERSION = "2.0.0";

    uint256 public constant SEQUENCER_GRACE = 1 hours;

    uint8 public immutable usdcDecimals;
    AggregatorV3Interface public immutable usdcFeed;
    uint32 public immutable usdcMaxAge;
    uint256 private immutable usdcFeedUnit;

    /// @notice Zero disables the check; set it once a sequencer uptime feed is published for Elysium.
    AggregatorV3Interface public sequencerFeed;

    struct Feed {
        AggregatorV3Interface aggregator;
        uint32 maxAge;
        uint256 scale;
    }

    mapping(address token => Feed) public feeds;

    event FeedSet(address indexed token, address indexed aggregator, uint32 maxAge);
    event SequencerFeedSet(address indexed feed);

    error InvalidFeed();
    error Unpriced(address token);

    constructor(
        address owner_,
        AggregatorV3Interface sequencerFeed_,
        AggregatorV3Interface usdcFeed_,
        uint32 usdcMaxAge_,
        uint8 usdcDecimals_
    ) Ownable(owner_) {
        if (address(usdcFeed_) == address(0) || usdcMaxAge_ == 0) revert InvalidFeed();
        sequencerFeed = sequencerFeed_;
        usdcFeed = usdcFeed_;
        usdcMaxAge = usdcMaxAge_;
        usdcFeedUnit = 10 ** usdcFeed_.decimals();
        usdcDecimals = usdcDecimals_;
    }

    /// @param maxAge Longest accepted gap since the last update. Equity feeds typically have a 24h
    ///        heartbeat and stop during market closures, so this also decides when weekends go stale.
    function setFeed(address token, AggregatorV3Interface aggregator, uint32 maxAge) external onlyOwner {
        uint256 exponent = uint256(IERC20Metadata(token).decimals()) + aggregator.decimals();
        if (maxAge == 0 || exponent < usdcDecimals) revert InvalidFeed();
        feeds[token] = Feed(aggregator, maxAge, 10 ** (exponent - usdcDecimals));
        emit FeedSet(token, address(aggregator), maxAge);
    }

    function setSequencerFeed(AggregatorV3Interface feed) external onlyOwner {
        sequencerFeed = feed;
        emit SequencerFeedSet(address(feed));
    }

    function isFresh(address token) external view returns (bool fresh) {
        (fresh,) = _read(token);
    }

    function usdcValue(address token, uint256 amount) external view returns (uint256) {
        (bool fresh, uint256 price) = _read(token);
        if (!fresh) revert Unpriced(token);
        return Math.mulDiv(amount, price, feeds[token].scale);
    }

    function fromUsdcValue(address token, uint256 usdcAmount) external view returns (uint256) {
        (bool fresh, uint256 price) = _read(token);
        if (!fresh) revert Unpriced(token);
        return Math.mulDiv(usdcAmount, feeds[token].scale, price);
    }

    /// @dev `price` is the Equity Token price in USDC, at the Equity Token feed's decimals.
    function _read(address token) private view returns (bool fresh, uint256 price) {
        Feed memory f = feeds[token];
        if (address(f.aggregator) == address(0) || !_sequencerUp() || _corporateActionPending(token)) {
            return (false, 0);
        }
        (bool ok, uint256 usd) = _latest(f.aggregator, f.maxAge);
        if (!ok) return (false, 0);
        (bool usdcOk, uint256 usdcUsd) = _latest(usdcFeed, usdcMaxAge);
        if (!usdcOk) return (false, 0);
        return (true, Math.mulDiv(usd, usdcFeedUnit, usdcUsd));
    }

    function _latest(AggregatorV3Interface feed, uint32 maxAge) private view returns (bool, uint256) {
        try feed.latestRoundData() returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80) {
            if (answer <= 0 || updatedAt == 0 || updatedAt > block.timestamp || block.timestamp - updatedAt > maxAge) {
                return (false, 0);
            }
            return (true, uint256(answer));
        } catch {
            return (false, 0);
        }
    }

    function _sequencerUp() private view returns (bool) {
        AggregatorV3Interface feed = sequencerFeed;
        if (address(feed) == address(0)) return true;
        try feed.latestRoundData() returns (uint80, int256 answer, uint256 startedAt, uint256, uint80) {
            return answer == 0 && startedAt != 0 && block.timestamp - startedAt > SEQUENCER_GRACE;
        } catch {
            return false;
        }
    }

    /// @dev Some stock tokens expose `oraclePaused()` while a split or dividend multiplier is
    ///      being applied; prices are unreliable until it clears. Tokens without it are unaffected.
    function _corporateActionPending(address token) private view returns (bool) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("oraclePaused()"));
        return ok && data.length >= 32 && abi.decode(data, (bool));
    }
}
