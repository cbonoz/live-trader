# Model card — gbm_v1.1.0+20261224.ae18ca2a

- Key: `gbm_v1` · asset class `us_equity` · interval `1m` · horizon 5m
- Status: **candidate** (promoted: false)
- Feature schema: `v1` · training cutoff: `1798094500000` · train rows: 1527
- Champion rule: Beat baseline out-of-sample on Brier score AND pinball loss with 80% interval coverage in [0.75, 0.85].

## Out-of-sample metrics (identical test rows)

| Metric | Candidate | Baseline |
|---|---|---|
| Brier score | 0.27430913562766823 | 0.2494065315009144 |
| Pinball loss (mean) | 0.0004624044787873368 | 0.00045875308506761084 |
| 80% interval coverage | 0.8277227722772277 | 0.80990099009901 |
| Direction accuracy | 0.497029702970297 | 0.5485148514851486 |
| Sample size | 505 | 505 |

## Limitations

- Trained on historical final bars only; regime shifts, news, halts, and liquidity changes are not anticipated.
- Equity training excludes overnight gaps; horizon rows that would cross a session close must be purged by the data pipeline.
- Synthetic demo data produces synthetic metrics and does not demonstrate real-market performance.
- If the champion rule is not met, the server serves the transparent baseline instead; promotion is explicit and logged.
- Expected return shown by the sidecar uses the median (p50) return; the classifier probability is the primary direction estimate.
