"""Causal feature engineering shared by training and inference.

Every feature at anchor index i uses only bars with index <= i (all finalized at or before the anchor close).
No raw absolute price levels are used as features; everything is scaled/normalized for cross-instrument use.
"""
from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

FEATURE_SCHEMA_VERSION = "v1"

FEATURE_NAMES: list[str] = [
    "ret_1",
    "ret_3",
    "ret_5",
    "ret_10",
    "ret_20",
    "close_vs_sma20_atr",
    "close_vs_sma50_atr",
    "rsi_14",
    "macd_hist_norm",
    "atr_pct_14",
    "realized_vol_20",
    "bollinger_pct_b",
    "bollinger_bandwidth",
    "volume_z_20",
    "obv_slope_10",
    "high_low_atr",
    "adx_14",
    "log_volume",
]


def _rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi = 100.0 - 100.0 / (1.0 + rs)
    rsi = rsi.where(avg_loss != 0.0, 100.0)
    rsi = rsi.where(~((avg_loss == 0.0) & (avg_gain == 0.0)), 50.0)
    return rsi / 100.0


def _atr(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14) -> pd.Series:
    prev_close = close.shift(1)
    tr = pd.concat([(high - low), (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()


def _adx(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14) -> pd.Series:
    up_move = high.diff()
    down_move = -low.diff()
    plus_dm = pd.Series(np.where((up_move > down_move) & (up_move > 0), up_move, 0.0), index=close.index)
    minus_dm = pd.Series(np.where((down_move > up_move) & (down_move > 0), down_move, 0.0), index=close.index)
    atr = _atr(high, low, close, period).replace(0.0, np.nan)
    plus_di = 100.0 * plus_dm.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean() / atr
    minus_di = 100.0 * minus_dm.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean() / atr
    denom = (plus_di + minus_di).replace(0.0, np.nan)
    dx = 100.0 * (plus_di - minus_di).abs() / denom
    return dx.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean() / 100.0


def bars_to_frame(bars: list[dict[str, Any]]) -> pd.DataFrame:
    df = pd.DataFrame(bars)
    required = {"t", "o", "h", "l", "c", "v"}
    missing = required - set(df.columns)
    if missing:
        raise ValueError(f"bars missing columns: {sorted(missing)}")
    df = df[list(["t", "o", "h", "l", "c", "v"])].copy()
    df["t"] = pd.to_numeric(df["t"], errors="coerce")
    for col in ("o", "h", "l", "c", "v"):
        df[col] = pd.to_numeric(df[col], errors="coerce")
    df = df.dropna().drop_duplicates(subset=["t"]).sort_values("t").reset_index(drop=True)
    return df


def build_features(bars: list[dict[str, Any]]) -> pd.DataFrame:
    """Return a DataFrame of features aligned row-for-row with sorted unique bars (NaN during warm-up)."""
    df = bars_to_frame(bars)
    close = df["c"].astype(float)
    high = df["h"].astype(float)
    low = df["l"].astype(float)
    volume = df["v"].astype(float)
    log_close = np.log(close.clip(lower=1e-12))

    feats: dict[str, pd.Series] = {}
    for n in (1, 3, 5, 10, 20):
        feats[f"ret_{n}"] = log_close.diff(n)

    atr = _atr(high, low, close, 14)
    atr_safe = atr.replace(0.0, np.nan)
    sma20 = close.rolling(20, min_periods=20).mean()
    sma50 = close.rolling(50, min_periods=50).mean()
    feats["close_vs_sma20_atr"] = (close - sma20) / atr_safe
    feats["close_vs_sma50_atr"] = (close - sma50) / atr_safe
    feats["rsi_14"] = _rsi(close, 14)

    ema12 = close.ewm(span=12, adjust=False, min_periods=12).mean()
    ema26 = close.ewm(span=26, adjust=False, min_periods=26).mean()
    macd = ema12 - ema26
    signal = macd.ewm(span=9, adjust=False, min_periods=9).mean()
    feats["macd_hist_norm"] = (macd - signal) / close.replace(0.0, np.nan)

    feats["atr_pct_14"] = atr / close.replace(0.0, np.nan)
    feats["realized_vol_20"] = np.log(close).diff().rolling(20, min_periods=20).std()

    std20 = close.rolling(20, min_periods=20).std(ddof=0)
    upper = sma20 + 2.0 * std20
    lower = sma20 - 2.0 * std20
    width = (upper - lower).replace(0.0, np.nan)
    feats["bollinger_pct_b"] = (close - lower) / width
    feats["bollinger_bandwidth"] = (upper - lower) / sma20.replace(0.0, np.nan)

    med = volume.rolling(20, min_periods=20).median()
    mad = (volume - med).abs().rolling(20, min_periods=20).mean()
    feats["volume_z_20"] = ((volume - med) / mad.replace(0.0, np.nan)).clip(-10.0, 10.0)

    direction = np.sign(close.diff()).fillna(0.0)
    obv = (direction * volume).cumsum()
    feats["obv_slope_10"] = obv.diff(10) / volume.rolling(10, min_periods=10).mean().replace(0.0, np.nan)
    feats["high_low_atr"] = (high - low) / atr_safe
    feats["adx_14"] = _adx(high, low, close, 14)
    feats["log_volume"] = np.log1p(volume.clip(lower=0.0))

    out = pd.DataFrame({name: feats[name].astype(float) for name in FEATURE_NAMES})
    out = out.replace([np.inf, -np.inf], np.nan)
    return out


def latest_feature_row(bars: list[dict[str, Any]]) -> tuple[np.ndarray | None, int | None]:
    """Causal feature vector for the last bar in `bars`. Returns (None, None) when features are not all finite yet."""
    if len(bars) < 60:
        return None, None
    frame = bars_to_frame(bars)
    feats = build_features(frame.to_dict("records"))
    if feats.empty:
        return None, None
    row = feats.iloc[-1].to_numpy(dtype=float)
    if not np.all(np.isfinite(row)):
        return None, None
    return row, int(frame["t"].iloc[-1])


def make_training_rows(bars: list[dict[str, Any]], interval_minutes: int, horizon_minutes: int) -> tuple[pd.DataFrame, pd.Series, pd.Series, np.ndarray]:
    """Build (features, forward simple return target, anchor timestamps, raw returns series) with causal features and forward labels.

    Rows where features are not finite are dropped. The label at anchor i is close[i+k]/close[i]-1 where k = horizon / interval.
    Callers must split strictly by time with a purge gap >= k bars to prevent label overlap.
    """
    k = int(round(horizon_minutes / interval_minutes))
    if k < 1:
        raise ValueError("horizon must be at least one interval")
    df = bars_to_frame(bars)
    feats = build_features(df.to_dict("records"))
    close = df["c"].astype(float).to_numpy()
    forward = np.full(len(close), np.nan)
    if k < len(close):
        forward[:-k] = close[k:] / close[:-k] - 1.0
    mask = np.isfinite(feats.to_numpy()).all(axis=1) & np.isfinite(forward)
    X = feats.loc[mask].reset_index(drop=True)
    y = pd.Series(forward[mask])
    t = pd.Series(df["t"].to_numpy()[mask])
    rets = pd.Series(forward)
    return X, y, t, rets.to_numpy()


def baseline_predictions(forward_returns: np.ndarray, indices: np.ndarray, k: int, window: int = 500, min_samples: int = 30) -> list[dict[str, float] | None]:
    """Causal baseline_drift_vol for each anchor index using only realized returns of earlier, fully completed horizons.

    For anchor i, trailing outcome j is usable when j + k <= i - k + k? Concretely only j <= i - k so that the outcome
    at j (which completes at j+k) closes at or before anchor i. This mirrors the in-server baseline's "no overlap" rule.
    """
    out: list[dict[str, float] | None] = []
    for i in indices:
        lo = max(0, int(i) - k - window + 1)
        hi = int(i) - k + 1  # exclusive; last usable j is i - k
        hist = forward_returns[lo:hi]
        hist = hist[np.isfinite(hist)]
        if len(hist) < min_samples:
            out.append(None)
            continue
        wins = float(np.sum(hist > 0))
        p_up = (wins + 1.0) / (len(hist) + 2.0)
        q10, q50, q90 = np.quantile(hist, [0.1, 0.5, 0.9])
        out.append(
            {
                "directionProbUp": float(p_up),
                "p10": float(q10),
                "p50": float(q50),
                "p90": float(q90),
                "expectedReturnBps": float(np.mean(hist) * 10_000.0),
            }
        )
    return out


def pinball_loss(y: np.ndarray, pred_quantiles: dict[str, np.ndarray]) -> float:
    losses: list[float] = []
    for q, key in ((0.1, "p10"), (0.5, "p50"), (0.9, "p90")):
        pred = pred_quantiles[key]
        diff = y - pred
        losses.append(float(np.mean(np.maximum(q * diff, (q - 1.0) * diff))))
    return float(np.mean(losses))


def brier_score(y_up: np.ndarray, prob_up: np.ndarray) -> float:
    return float(np.mean((prob_up - y_up) ** 2))


def metrics_for(y: np.ndarray, probs: np.ndarray, quantiles: dict[str, np.ndarray]) -> dict[str, float]:
    y_up = (y > 0).astype(float)
    p10, p50, p90 = quantiles["p10"], quantiles["p50"], quantiles["p90"]
    return {
        "sampleSize": int(len(y)),
        "brierScore": brier_score(y_up, probs),
        "directionAccuracy": float(np.mean((probs >= 0.5) == (y > 0))),
        "pinballLoss": pinball_loss(y, quantiles),
        "intervalCoverage": float(np.mean((y >= p10) & (y <= p90))),
        "medianAbsoluteErrorBps": float(np.median(np.abs(y - p50)) * 10_000.0),
    }


def finite_or_none(value: float) -> float | None:
    return float(value) if value is not None and math.isfinite(float(value)) else None
