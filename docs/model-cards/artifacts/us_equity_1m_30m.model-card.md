# Model card — gbm_v1.1.0+20261224.07f9ea39

- Key: `gbm_v1` · asset class `us_equity` · interval `1m` · horizon 30m
- Status: **candidate** (promoted: false)
- Feature schema: `v1` · training cutoff: `1798093600000` · train rows: 1512
- Champion rule: Beat baseline out-of-sample on Brier score AND pinball loss with 80% interval coverage in [0.75, 0.85].

## Out-of-sample metrics (identical test rows)

| Metric | Candidate | Baseline |
|---|---|---|
| Brier score | 0.3519815219212301 | 0.24434682323338225 |
| Pinball loss (mean) | 0.0013245444813121986 | 0.0011161930867615558 |
| 80% interval coverage | 0.8336842105263158 | 0.888421052631579 |
| Direction accuracy | 0.4336842105263158 | 0.6442105263157895 |
| Sample size | 475 | 475 |

## Limitations

- Trained on historical final bars only; regime shifts, news, halts, and liquidity changes are not anticipated.
- Equity training excludes overnight gaps; horizon rows that would cross a session close must be purged by the data pipeline.
- Synthetic demo data produces synthetic metrics and does not demonstrate real-market performance.
- If the champion rule is not met, the server serves the transparent baseline instead; promotion is explicit and logged.
- Expected return shown by the sidecar uses the median (p50) return; the classifier probability is the primary direction estimate.
