"""FastAPI inference sidecar for LiveTrader.

POST /predict accepts finalized bars (all closing at or before as_of) and returns one probabilistic forecast
from the artifact trained for (assetClass, interval, horizonMinutes). If no promoted (champion) artifact exists,
it returns 409 so the main server explicitly falls back to the in-server baseline_drift_vol — never a fake number.
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Literal

import joblib
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .model import predict_from_bundle

ML_MODEL_DIR = Path(os.environ.get("ML_MODEL_DIR", str(Path(__file__).resolve().parent.parent / "artifacts")))
MODEL_CACHE: dict[str, dict[str, Any] | None] = {}

app = FastAPI(title="LiveTrader ML sidecar", version="1.0.0")


class Bar(BaseModel):
    t: int
    o: float
    h: float
    l: float
    c: float
    v: float


class PredictRequest(BaseModel):
    instrumentId: str
    assetClass: Literal["us_equity", "crypto_spot"]
    interval: Literal["1m", "5m"]
    horizonMinutes: int = Field(ge=1, le=240)
    asOf: int
    bars: list[Bar]


def artifact_path(asset_class: str, interval: str, horizon_minutes: int) -> Path:
    return ML_MODEL_DIR / f"{asset_class}_{interval}_{horizon_minutes}m.joblib"


def load_bundle(asset_class: str, interval: str, horizon_minutes: int) -> dict[str, Any] | None:
    key = f"{asset_class}_{interval}_{horizon_minutes}m"
    if key in MODEL_CACHE:
        return MODEL_CACHE[key]
    path = artifact_path(asset_class, interval, horizon_minutes)
    if not path.exists():
        MODEL_CACHE[key] = None
        return None
    try:
        bundle = joblib.load(path)
    except Exception:
        MODEL_CACHE[key] = None
        return None
    MODEL_CACHE[key] = bundle
    return bundle


@app.get("/health")
def health() -> dict[str, Any]:
    loaded: list[str] = []
    if ML_MODEL_DIR.exists():
        for p in sorted(ML_MODEL_DIR.glob("*.joblib")):
            loaded.append(p.stem)
    return {"status": "ok", "modelDir": str(ML_MODEL_DIR), "artifacts": loaded, "service": "livetrader-ml"}


@app.post("/predict")
def predict(req: PredictRequest) -> dict[str, Any]:
    bundle = load_bundle(req.assetClass, req.interval, req.horizonMinutes)
    if bundle is None:
        raise HTTPException(status_code=409, detail=f"No model artifact for {req.assetClass}/{req.interval}/{req.horizonMinutes}m — server should use baseline")
    if not bool(bundle.get("champion", False)):
        raise HTTPException(status_code=409, detail="Only a promoted champion artifact may be served; this artifact is an unevaluated candidate")
    result = predict_from_bundle(bundle, [b.model_dump() for b in req.bars], req.asOf)
    if result is None:
        raise HTTPException(status_code=422, detail="Insufficient or non-finite causal features at as_of")
    return result
