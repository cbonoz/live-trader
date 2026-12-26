#!/usr/bin/env python3
"""Train and evaluate forecast candidates with time-ordered walk-forward validation.

Examples:
  uv run python train.py --out artifacts --horizons 5,15,30 --interval 1m --asset-class us_equity
  uv run python train.py --data bars.csv --out artifacts --horizons 15,30,60 --interval 5m --asset-class us_equity
  uv run python train.py --data crypto_1m.csv --out artifacts --horizons 5,15,30 --interval 1m --asset-class crypto_spot

Without --data, a deterministic SYNTHETIC dataset is generated (clearly labeled in the model card) for demo/testing.
Training never runs in the request path. Promotion is reported in metrics.json/model-card; a candidate that does not
beat the baseline is not served by /predict.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

from app.model import synthetic_bars, train_candidate


def main() -> int:
    parser = argparse.ArgumentParser(description="Train LiveTrader candidate forecast models")
    parser.add_argument("--data", help="CSV with columns t,o,h,l,c,v (optional; synthetic data if omitted)")
    parser.add_argument("--asset-class", choices=["us_equity", "crypto_spot"], default="us_equity")
    parser.add_argument("--interval", choices=["1m", "5m"], default="1m")
    parser.add_argument("--horizons", default="5,15,30")
    parser.add_argument("--out", default="artifacts")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--rows", type=int, default=2600, help="synthetic row count when --data is omitted")
    args = parser.parse_args()

    if args.data:
        df = pd.read_csv(args.data)
        bars = df[["t", "o", "h", "l", "c", "v"]].to_dict("records")
        source = f"csv:{args.data}"
    else:
        bars = synthetic_bars(n=args.rows, seed=7, interval_ms=60_000 if args.interval == "1m" else 300_000)
        source = "SYNTHETIC (not real market data)"

    horizons = [int(h) for h in args.horizons.split(",") if h.strip()]
    summary = []
    for horizon in horizons:
        result = train_candidate(
            bars,
            asset_class=args.asset_class,
            interval=args.interval,
            horizon_minutes=horizon,
            out_dir=args.out,
            seed=args.seed,
        )
        cand = result.metrics.get("candidate", {})
        base = result.metrics.get("baseline", {})
        summary.append(
            {
                "assetClass": args.asset_class,
                "interval": args.interval,
                "horizonMinutes": horizon,
                "modelVersion": result.model_version,
                "champion": result.champion,
                "brierCandidate": cand.get("brierScore"),
                "brierBaseline": base.get("brierScore"),
                "pinballCandidate": cand.get("pinballLoss"),
                "pinballBaseline": base.get("pinballLoss"),
                "coverageCandidate": cand.get("intervalCoverage"),
                "artifact": str(result.path),
            }
        )
    print(json.dumps({"dataSource": source, "rows": len(bars), "results": summary}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
