from __future__ import annotations

import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.features import FEATURE_NAMES, build_features, latest_feature_row, make_training_rows  # noqa: E402
from app.model import predict_from_bundle, synthetic_bars, train_candidate  # noqa: E402


def test_features_are_causal_under_future_mutation():
    bars = synthetic_bars(n=400, seed=3)
    anchor_idx = 250
    base = build_features(bars[: anchor_idx + 1])
    assert list(base.columns) == FEATURE_NAMES
    # Mutate every future bar wildly: features computed on bars up to the anchor must be bit-identical.
    mutated = [dict(b) for b in bars]
    for i in range(anchor_idx + 1, len(mutated)):
        mutated[i]["c"] = mutated[i]["c"] * 50.0
        mutated[i]["h"] = mutated[i]["h"] * 60.0
        mutated[i]["l"] = mutated[i]["l"] * 0.1
        mutated[i]["v"] = mutated[i]["v"] * 100.0
    after = build_features(mutated[: anchor_idx + 1])
    assert np.allclose(base.to_numpy(), after.to_numpy(), equal_nan=True)
    # And the full-frame feature row at the anchor index is unchanged by future bars too
    full_base = build_features(bars).iloc[anchor_idx].to_numpy()
    full_mut = build_features(mutated).iloc[anchor_idx].to_numpy()
    assert np.allclose(full_base, full_mut, equal_nan=True)


def test_training_labels_are_forward_returns_and_align():
    bars = synthetic_bars(n=300, seed=5)
    X, y, t, returns = make_training_rows(bars, interval_minutes=1, horizon_minutes=5)
    assert len(X) == len(y) == len(t)
    assert len(X) > 150
    # first usable label corresponds to index i where close[i+5]/close[i]-1 matches
    closes = np.array([b["c"] for b in bars])
    ts_to_idx = {b["t"]: i for i, b in enumerate(bars)}
    i0 = ts_to_idx[int(t.iloc[0])]
    assert np.isclose(y.iloc[0], closes[i0 + 5] / closes[i0] - 1.0, rtol=1e-9)
    k = 5
    train_idx = np.arange(0, int(len(X) * 0.60))
    cal_idx = np.arange(int(len(X) * 0.60) + k, int(len(X) * 0.80))
    test_idx = np.arange(int(len(X) * 0.80) + k, len(X))
    # No test row precedes calibration or training rows; purge gap >= k between slices
    assert cal_idx[0] - train_idx[-1] > k
    assert test_idx[0] - cal_idx[-1] > k


def test_latest_feature_row_warmup_returns_none():
    short = synthetic_bars(n=30, seed=2)
    row, ts = latest_feature_row(short)
    assert row is None and ts is None
    row2, ts2 = latest_feature_row(synthetic_bars(n=120, seed=2))
    assert row2 is not None and ts2 is not None
    assert row2.shape == (len(FEATURE_NAMES),)
    assert np.all(np.isfinite(row2))


def test_train_candidate_writes_artifacts_and_metrics(tmp_path: Path):
    bars = synthetic_bars(n=1800, seed=11)
    result = train_candidate(bars, asset_class="us_equity", interval="1m", horizon_minutes=5, out_dir=tmp_path, seed=42)
    assert result.path.exists()
    metrics = result.metrics
    assert metrics["modelKey"] == "gbm_v1"
    assert metrics["champion"] in (True, False)
    for key in ("brierScore", "pinballLoss", "intervalCoverage", "directionAccuracy", "sampleSize"):
        assert key in metrics["candidate"]
        if metrics["baseline"].get("sampleSize", 0) > 0:
            assert key in metrics["baseline"]
    assert metrics["split"]["purgeGapRows"] == 5
    assert metrics["split"]["firstTestTimestamp"] < metrics["split"]["lastTestTimestamp"]
    # Promotion rule is applied automatically, never hand-picked
    if metrics["champion"]:
        assert metrics["candidatePairedWithBaseline"]["brierScore"] <= metrics["baseline"]["brierScore"]
        assert metrics["candidatePairedWithBaseline"]["pinballLoss"] <= metrics["baseline"]["pinballLoss"]
        assert 0.75 <= metrics["candidatePairedWithBaseline"]["intervalCoverage"] <= 0.85
    # Model card files exist
    assert (tmp_path / "us_equity_1m_5m.model-card.json").exists()
    assert (tmp_path / "us_equity_1m_5m.model-card.md").exists()
    assert (tmp_path / "us_equity_1m_5m.metrics.json").exists()


def test_predict_from_bundle_is_causal_and_bounded(tmp_path: Path):
    bars = synthetic_bars(n=1500, seed=13)
    # Train on the first 1000 bars only, predict on later data
    trained_bars = bars[:1000]
    out = tmp_path / "art"
    result = train_candidate(trained_bars, asset_class="us_equity", interval="1m", horizon_minutes=5, out_dir=out, seed=1)
    import joblib

    bundle = joblib.load(result.path)
    anchor_bars = bars[:1200]
    as_of = anchor_bars[-1]["t"] + 60_000
    pred = predict_from_bundle(bundle, anchor_bars, as_of)
    assert pred is not None
    assert 0.0 <= pred["directionProbUp"] <= 1.0
    q = pred["quantiles"]
    assert q["p10"] <= q["p50"] <= q["p90"]
    # Future mutations after as_of must not change the prediction
    mutated = [dict(b) for b in anchor_bars] + [dict(b, c=b["c"] * 3, h=b["h"] * 3, v=b["v"] * 5) for b in bars[1200:1300]]
    pred2 = predict_from_bundle(bundle, mutated, as_of)
    assert pred2 is not None
    assert pred2["directionProbUp"] == pred["directionProbUp"]
    assert pred2["quantiles"] == pred["quantiles"]


def test_api_predict_contract(tmp_path: Path):
    from fastapi.testclient import TestClient
    from app import main as ml_main

    bars = synthetic_bars(n=1200, seed=17)
    result = train_candidate(bars[:900], asset_class="us_equity", interval="1m", horizon_minutes=5, out_dir=tmp_path, seed=2)
    # Force the artifact to be promoted in a test copy so the /predict contract can be exercised end-to-end.
    import joblib

    bundle = joblib.load(result.path)
    bundle["champion"] = True
    joblib.dump(bundle, result.path)
    ml_main.ML_MODEL_DIR = tmp_path
    ml_main.MODEL_CACHE.clear()
    client = TestClient(ml_main.app)
    assert client.get("/health").status_code == 200
    bars_payload = bars[:1000]
    as_of = bars_payload[-1]["t"] + 60_000
    resp = client.post(
        "/predict",
        json={"instrumentId": "us_equity:SPY", "assetClass": "us_equity", "interval": "1m", "horizonMinutes": 5, "asOf": as_of, "bars": bars_payload},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["modelKey"] == "gbm_v1"
    assert 0.0 <= body["directionProbUp"] <= 1.0
    assert body["quantiles"]["p10"] <= body["quantiles"]["p50"] <= body["quantiles"]["p90"]
    # Missing artifact → 409 (server falls back to baseline)
    resp_missing = client.post(
        "/predict",
        json={"instrumentId": "us_equity:SPY", "assetClass": "us_equity", "interval": "1m", "horizonMinutes": 15, "asOf": as_of, "bars": bars_payload},
    )
    assert resp_missing.status_code == 409
