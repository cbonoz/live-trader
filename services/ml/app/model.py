"""Walk-forward training, evaluation, and champion selection for forecast candidates.

Protocol (PROMPT.md §10.4–10.5):
- time-ordered split only; never shuffle;
- purge/embargo of at least the horizon (k bars) between train / calibration / test;
- candidate must beat the transparent baseline out-of-sample on BOTH Brier score and pinball loss,
  with 80% interval coverage in [0.75, 0.85], to be promoted (champion=True);
- each run produces immutable artifacts: model.joblib + metrics.json + model_card.md, with a version suffix
  derived from the training cutoff and artifact content hash.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor, HistGradientBoostingClassifier

from .features import (
    FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    baseline_predictions,
    build_features,
    make_training_rows,
    metrics_for,
)

MODEL_KEY = "gbm_v1"
COVERAGE_MIN = 0.75
COVERAGE_MAX = 0.85


def synthetic_bars(n: int = 2600, seed: int = 7, start_ts: int = 1_798_000_000_000, interval_ms: int = 60_000) -> list[dict[str, Any]]:
    """Deterministic synthetic 1m bars with regime shifts and volatility clustering (clearly synthetic; for demo/tests only)."""
    rng = np.random.default_rng(seed)
    price = 100.0
    bars: list[dict[str, Any]] = []
    vol = 0.0008
    drift = 0.0
    for i in range(n):
        if i % 400 == 0:
            drift = rng.normal(0.0, 0.00002)
        vol = float(np.clip(0.94 * vol + 0.06 * 0.0008 + rng.normal(0.0, 0.00008), 0.0003, 0.004))
        shock = rng.normal(drift, vol) + 0.00015 * np.sin(i / 30.0)
        o = price
        c = max(1.0, o * (1.0 + shock))
        h = max(o, c) * (1.0 + abs(rng.normal(0.0, vol * 0.4)))
        l = min(o, c) * (1.0 - abs(rng.normal(0.0, vol * 0.4)))
        v = float(max(1.0, 5000.0 * (1.0 + rng.normal(0.0, 0.35)) * (1.0 + 0.9 * abs(shock) / vol)))
        bars.append({"t": start_ts + i * interval_ms, "o": round(o, 4), "h": round(h, 4), "l": round(l, 4), "c": round(c, 4), "v": round(v, 2)})
        price = c
    return bars


@dataclass
class TrainedArtifacts:
    path: Path
    model_version: str
    champion: bool
    metrics: dict[str, Any]
    model_card: dict[str, Any]


def _purged_split(n: int, k: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Indices for train, calibration, test over rows sorted by time. Labels at index i use bars i..i+k, so drop k rows at each boundary."""
    if n < 200 + 2 * k:
        raise ValueError(f"not enough rows to train with purge gap {k}: need at least {200 + 2 * k}, got {n}")
    train_end = int(n * 0.60)
    cal_end = int(n * 0.80)
    train_idx = np.arange(0, train_end)
    cal_idx = np.arange(train_end + k, cal_end)
    test_idx = np.arange(cal_end + k, n)
    all_idx = np.concatenate([train_idx, cal_idx, test_idx])
    return train_idx, cal_idx, test_idx, all_idx


def train_candidate(
    bars: list[dict[str, Any]],
    *,
    asset_class: str,
    interval: str,
    horizon_minutes: int,
    out_dir: str | Path,
    seed: int = 42,
    model_mode: str = "auto",
) -> TrainedArtifacts:
    """Train a pooled candidate for (asset_class, interval, horizon) and write immutable artifacts to out_dir."""
    interval_minutes = 1 if interval == "1m" else 5
    k = int(round(horizon_minutes / interval_minutes))
    X, y, t, forward_returns = make_training_rows(bars, interval_minutes, horizon_minutes)
    # Anchor raw indices in the bar frame: rows were masked, so map by timestamp to bar index for causal baseline.
    df = pd.DataFrame(bars).sort_values("t").drop_duplicates("t").reset_index(drop=True)
    ts_to_index = {int(ts): i for i, ts in enumerate(df["t"].astype("int64"))}
    anchor_indices_full = np.array([ts_to_index[int(ts)] for ts in t], dtype=int)
    n = len(X)
    train_idx, cal_idx, test_idx, _ = _purged_split(n, k)
    if len(test_idx) < 40 or len(cal_idx) < 20:
        raise ValueError("not enough rows in evaluation slices")

    Xv = X.to_numpy(dtype=float)
    yv = y.to_numpy(dtype=float)
    y_up = (yv > 0).astype(int)

    if model_mode == "baseline":
        return write_model_card_and_metrics(
            out_dir=out_dir,
            asset_class=asset_class,
            interval=interval,
            horizon_minutes=horizon_minutes,
            model_version=None,
            champion=False,
            candidate_metrics={},
            baseline_metrics=metrics_for(yv[test_idx], np.full(len(test_idx), 0.5), {q: np.zeros(len(test_idx)) for q in ("p10", "p50", "p90")}),
            training_cutoff=int(t.iloc[train_idx[-1]]),
            sample_size=len(train_idx),
            artifact_path=None,
            artifact_hash=None,
        )

    clf = HistGradientBoostingClassifier(max_iter=120, max_depth=3, learning_rate=0.06, l2_regularization=1.0, random_state=seed)
    clf.fit(Xv[train_idx], y_up[train_idx])
    q_models: dict[str, GradientBoostingRegressor] = {}
    for key, alpha in (("p10", 0.1), ("p50", 0.5), ("p90", 0.9)):
        reg = GradientBoostingRegressor(loss="quantile", alpha=alpha, n_estimators=90, max_depth=2, learning_rate=0.05, subsample=0.9, random_state=seed + int(alpha * 100))
        reg.fit(Xv[train_idx], yv[train_idx])
        q_models[key] = reg

    # Conformal-style symmetric widening fitted on the time-ordered calibration slice to target 80% coverage.
    def raw_quantiles(matrix: np.ndarray) -> dict[str, np.ndarray]:
        return {key: q_models[key].predict(matrix) for key in ("p10", "p50", "p90")}

    cal_q = raw_quantiles(Xv[cal_idx])
    cal_lo = np.minimum(cal_q["p10"], cal_q["p50"])
    cal_hi = np.maximum(cal_q["p90"], cal_q["p50"])
    cal_y = yv[cal_idx]
    delta = 0.0
    target = 0.80
    if len(cal_y) and np.mean((cal_y >= cal_lo) & (cal_y <= cal_hi)) < target:
        widths = np.maximum(0.0, np.maximum(cal_lo - cal_y, cal_y - cal_hi))  # distance outside current band
        needed = np.quantile(widths, target)
        delta = float(max(0.0, needed)) * 1.02

    def calibrated_quantiles(matrix: np.ndarray) -> dict[str, np.ndarray]:
        q = raw_quantiles(matrix)
        p50 = q["p50"]
        p10 = np.minimum(q["p10"] - delta, p50)
        p90 = np.maximum(q["p90"] + delta, p50)
        return {"p10": p10, "p50": p50, "p90": p90}

    test_probs = clf.predict_proba(Xv[test_idx])[:, 1]
    test_quant = calibrated_quantiles(Xv[test_idx])
    cand_metrics = metrics_for(yv[test_idx], test_probs, test_quant)

    # Baseline over identical test rows using only returns of earlier completed horizons.
    baseline_rows = baseline_predictions(forward_returns, anchor_indices_full[test_idx], k)
    usable = [i for i, row in enumerate(baseline_rows) if row is not None]
    base_metrics: dict[str, float]
    paired_cand_metrics: dict[str, float]
    if len(usable) < 20:
        base_metrics = {"sampleSize": 0}
        paired_cand_metrics = {"sampleSize": 0}
        champion = False
    else:
        b_probs = np.array([baseline_rows[i]["directionProbUp"] for i in usable], dtype=float)
        b_quant = {q: np.array([baseline_rows[i][q] for i in usable], dtype=float) for q in ("p10", "p50", "p90")}
        base_metrics = metrics_for(yv[test_idx][usable], b_probs, b_quant)
        paired_cand_metrics = metrics_for(
            yv[test_idx][usable],
            test_probs[usable],
            {q: test_quant[q][usable] for q in ("p10", "p50", "p90")},
        )
        champion = bool(
            paired_cand_metrics["brierScore"] <= base_metrics["brierScore"]
            and paired_cand_metrics["pinballLoss"] <= base_metrics["pinballLoss"]
            and COVERAGE_MIN <= paired_cand_metrics["intervalCoverage"] <= COVERAGE_MAX
        )

    training_cutoff = int(t.iloc[train_idx[-1]])
    version_seed = f"{MODEL_KEY}|{asset_class}|{interval}|{horizon_minutes}|{training_cutoff}|{policy_mode_hash(model_mode)}|{delta:.8f}".encode()
    suffix = hashlib.sha256(version_seed).hexdigest()[:8]
    model_version = f"{MODEL_KEY}.1.0+{datetime.fromtimestamp(training_cutoff / 1000, tz=timezone.utc).strftime('%Y%m%d')}.{suffix}"

    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    artifact_path = out_path / f"{asset_class}_{interval}_{horizon_minutes}m.joblib"
    bundle: dict[str, Any] = {
        "model_key": MODEL_KEY,
        "model_version": model_version,
        "asset_class": asset_class,
        "interval": interval,
        "horizon_minutes": horizon_minutes,
        "feature_names": FEATURE_NAMES,
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "classifier": clf,
        "quantile_models": q_models,
        "conformal_delta": delta,
        "training_cutoff": training_cutoff,
        "sample_size": int(len(train_idx)),
        "champion": champion,
        "metrics": {"candidate": cand_metrics, "baseline": base_metrics, "candidate_paired": paired_cand_metrics},
    }
    joblib.dump(bundle, artifact_path, compress=3)
    artifact_hash = hashlib.sha256(artifact_path.read_bytes()).hexdigest()
    metrics = {
        "modelKey": MODEL_KEY,
        "modelVersion": model_version,
        "assetClass": asset_class,
        "interval": interval,
        "horizonMinutes": horizon_minutes,
        "champion": champion,
        "promotionRule": "candidate beats baseline on Brier score AND pinball loss out-of-sample with 80% interval coverage in [0.75, 0.85]",
        "candidate": cand_metrics,
        "candidatePairedWithBaseline": paired_cand_metrics,
        "baseline": base_metrics,
        "conformalDelta": delta,
        "split": {
            "kind": "time-ordered walk-forward with purge gap",
            "purgeGapRows": k,
            "trainRows": int(len(train_idx)),
            "calibrationRows": int(len(cal_idx)),
            "testRows": int(len(test_idx)),
            "firstTestTimestamp": int(t.iloc[test_idx[0]]),
            "lastTestTimestamp": int(t.iloc[test_idx[-1]]),
        },
        "featureSchemaVersion": FEATURE_SCHEMA_VERSION,
        "featureNames": FEATURE_NAMES,
        "trainingCutoff": training_cutoff,
        "artifact": {"path": str(artifact_path), "sha256": artifact_hash},
        "data": {"source": "provided_bars", "rows": int(len(bars)), "note": "Labels are future simple returns; features strictly causal; synthetic data clearly labeled in model card."},
    }
    artifact = write_model_card_and_metrics(
        out_dir=out_dir,
        asset_class=asset_class,
        interval=interval,
        horizon_minutes=horizon_minutes,
        model_version=model_version,
        champion=champion,
        candidate_metrics=cand_metrics,
        baseline_metrics=base_metrics,
        paired_metrics=paired_cand_metrics,
        training_cutoff=training_cutoff,
        sample_size=len(train_idx),
        artifact_path=str(artifact_path),
        artifact_hash=artifact_hash,
    )
    (out_path / f"{asset_class}_{interval}_{horizon_minutes}m.metrics.json").write_text(json.dumps(metrics, indent=2))
    return TrainedArtifacts(path=artifact_path, model_version=model_version, champion=champion, metrics=metrics, model_card=metrics)


def policy_mode_hash(model_mode: str) -> str:
    return hashlib.sha256(model_mode.encode()).hexdigest()[:4]


def write_model_card_and_metrics(
    *,
    out_dir: str | Path,
    asset_class: str,
    interval: str,
    horizon_minutes: int,
    model_version: str | None,
    champion: bool,
    candidate_metrics: dict[str, Any],
    baseline_metrics: dict[str, Any],
    training_cutoff: int,
    sample_size: int,
    artifact_path: str | None,
    artifact_hash: str | None,
    paired_metrics: dict[str, Any] | None = None,
) -> TrainedArtifacts:
    out_path = Path(out_dir)
    out_path.mkdir(parents=True, exist_ok=True)
    card = {
        "modelVersion": model_version or f"{MODEL_KEY}.unpromoted",
        "modelKey": MODEL_KEY,
        "assetClass": asset_class,
        "interval": interval,
        "horizonMinutes": horizon_minutes,
        "status": "champion" if champion else "candidate",
        "promoted": bool(champion),
        "championRule": "Beat baseline out-of-sample on Brier score AND pinball loss with 80% interval coverage in [0.75, 0.85].",
        "description": "Candidate: gradient-boosted classifier for P(return > 0) plus three gradient-boosted quantile regressors (p10/p50/p90, pinball loss) and calibration-slice conformal widening; causal features only, no raw price levels.",
        "featureSchemaVersion": FEATURE_SCHEMA_VERSION,
        "trainingCutoff": training_cutoff,
        "sampleSize": sample_size,
        "candidateMetrics": candidate_metrics,
        "baselineMetrics": baseline_metrics,
        "pairedCandidateMetrics": paired_metrics or {},
        "artifact": {"path": artifact_path, "sha256": artifact_hash},
        "limitations": [
            "Trained on historical final bars only; regime shifts, news, halts, and liquidity changes are not anticipated.",
            "Equity training excludes overnight gaps; horizon rows that would cross a session close must be purged by the data pipeline.",
            "Synthetic demo data produces synthetic metrics and does not demonstrate real-market performance.",
            "If the champion rule is not met, the server serves the transparent baseline instead; promotion is explicit and logged.",
            "Expected return shown by the sidecar uses the median (p50) return; the classifier probability is the primary direction estimate.",
        ],
    }
    card_path = out_path / f"{asset_class}_{interval}_{horizon_minutes}m.model-card.json"
    card_path.write_text(json.dumps(card, indent=2))
    md = [
        f"# Model card — {card['modelVersion']}",
        "",
        f"- Key: `{MODEL_KEY}` · asset class `{asset_class}` · interval `{interval}` · horizon {horizon_minutes}m",
        f"- Status: **{card['status']}** (promoted: {str(card['promoted']).lower()})",
        f"- Feature schema: `{FEATURE_SCHEMA_VERSION}` · training cutoff: `{training_cutoff}` · train rows: {sample_size}",
        f"- Champion rule: {card['championRule']}",
        "",
        "## Out-of-sample metrics (identical test rows)",
        "",
        "| Metric | Candidate | Baseline |",
        "|---|---|---|",
        f"| Brier score | {candidate_metrics.get('brierScore', '—')} | {baseline_metrics.get('brierScore', '—')} |",
        f"| Pinball loss (mean) | {candidate_metrics.get('pinballLoss', '—')} | {baseline_metrics.get('pinballLoss', '—')} |",
        f"| 80% interval coverage | {candidate_metrics.get('intervalCoverage', '—')} | {baseline_metrics.get('intervalCoverage', '—')} |",
        f"| Direction accuracy | {candidate_metrics.get('directionAccuracy', '—')} | {baseline_metrics.get('directionAccuracy', '—')} |",
        f"| Sample size | {candidate_metrics.get('sampleSize', '—')} | {baseline_metrics.get('sampleSize', '—')} |",
        "",
        "## Limitations",
        "",
        *[f"- {item}" for item in card["limitations"]],
        "",
    ]
    (out_path / f"{asset_class}_{interval}_{horizon_minutes}m.model-card.md").write_text("\n".join(md))
    return TrainedArtifacts(
        path=Path(artifact_path or card_path),
        model_version=card["modelVersion"],
        champion=champion,
        metrics={"candidate": candidate_metrics, "baseline": baseline_metrics},
        model_card=card,
    )


def predict_from_bundle(bundle: dict[str, Any], bars: list[dict[str, Any]], as_of: int) -> dict[str, Any] | None:
    """Predict using a loaded artifact bundle. Only bars finalized at or before as_of are used (causal)."""
    interval_ms = 60_000 if bundle["interval"] == "1m" else 300_000
    usable = [b for b in bars if int(b["t"]) + interval_ms <= as_of]
    if len(usable) < 60:
        return None
    usable.sort(key=lambda b: int(b["t"]))
    feats = build_features(usable)
    row = feats.iloc[-1].to_numpy(dtype=float)
    if not np.all(np.isfinite(row)):
        return None
    matrix = row.reshape(1, -1)
    clf = bundle["classifier"]
    prob = float(clf.predict_proba(matrix)[0, 1])
    qms = bundle["quantile_models"]
    delta = float(bundle.get("conformal_delta", 0.0))
    p10 = float(qms["p10"].predict(matrix)[0])
    p50 = float(qms["p50"].predict(matrix)[0])
    p90 = float(qms["p90"].predict(matrix)[0])
    p10 = min(p10 - delta, p50)
    p90 = max(p90 + delta, p50)
    return {
        "modelKey": bundle["model_key"],
        "modelVersion": bundle["model_version"],
        "status": "ok",
        "directionProbUp": prob,
        "expectedReturnBps": p50 * 10_000.0,
        "quantiles": {"p10": p10, "p50": p50, "p90": p90},
        "trainingCutoff": bundle.get("training_cutoff"),
        "sampleSize": bundle.get("sample_size"),
        "featureSchemaVersion": bundle.get("feature_schema_version", FEATURE_SCHEMA_VERSION),
    }
