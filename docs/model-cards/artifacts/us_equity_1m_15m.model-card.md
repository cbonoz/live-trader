# Model card — gbm_v1.1.0+20261224.b27ed397

- Key: `gbm_v1` · asset class `us_equity` · interval `1m` · horizon 15m
- Status: **candidate** (promoted: false)
- Feature schema: `v1` · training cutoff: `1798094140000` · train rows: 1521
- Champion rule: Beat baseline out-of-sample on Brier score AND pinball loss with 80% interval coverage in [0.75, 0.85].

## Out-of-sample metrics (identical test rows)

| Metric | Candidate | Baseline |
|---|---|---|
| Brier score | 0.2937940627395697 | 0.2532964478847095 |
| Pinball loss (mean) | 0.0008688771245256451 | 0.0007928896747694631 |
| 80% interval coverage | 0.8032454361054767 | 0.845841784989858 |
| Direction accuracy | 0.5212981744421906 | 0.5598377281947262 |
| Sample size | 493 | 493 |

## Limitations

- Trained on historical final bars only; regime shifts, news, halts, and liquidity changes are not anticipated.
- Equity training excludes overnight gaps; horizon rows that would cross a session close must be purged by the data pipeline.
- Synthetic demo data produces synthetic metrics and does not demonstrate real-market performance.
- If the champion rule is not met, the server serves the transparent baseline instead; promotion is explicit and logged.
- Expected return shown by the sidecar uses the median (p50) return; the classifier probability is the primary direction estimate.
