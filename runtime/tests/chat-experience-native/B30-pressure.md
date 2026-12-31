# B30 native context pressure regression

Baseline 90c4c6fe93e0e32308aab5ff1d30ad97eb80388c. The old 65536-token Chat soft ceiling waited too long on the observed Q4 text workload. Native provider usage plus projected surface remains the source of truth; optional idle soft pressure now uses 18% of actual message capacity up to 32768 tokens, retaining up to 16384 tokens of recent material where native pressure permits. Hard/overflow thresholds remain unchanged. Retain and compact decisions are not history truncation. Reprice after final foreground usage and skip when old compactable span is below 4096 tokens, or another real agent on the same provider is running; the next eligible idle transition can try again. Native owner inbox cancellation and summary CAS/forget witnesses still protect original records.

The same actual rc.4 engine harness (loopback synthetic model, no production or paid calls) was run with the baseline and candidate:

| moderate pressure, 8 archival prompts | baseline | candidate |
| --- | ---: | ---: |
| final Chat message bytes | 147588 | 54025 |
| final complete request bytes | 209987 | 116424 |
| first 10 direct Chat request bytes | 1498652 | 1271370 |
| summary requests | 1 | 2 |
| summary request bytes | 135111 | 214130 |
| total above request bytes | 1633763 | 1485500 |
| original owner prompts retained | 8 | 8 |

Synthetic provider delay is not real Q4 TTFT. The baseline moderate regression failed the final reduced context assertion; candidate passed 12/12 including native history search, restart, task identifiers and owner rule changes. Large pressure 12/12 (58,165 final Chat messages vs 430,067 unmodified Work). Actual native shared-provider two Work request fixture 2/2: no optional compaction while two original Work requests were held; after delivery and next owner input, real checkpoint committed and five original records preserved. Idle cancellation 3/3: owner turn completed while the synthetic noncooperative summary was delayed 2.5s; late summary could not replace surface. Failed summary 1/1: no repeated charge in the same native multistep turn, direct tool succeeds. Synthetic only, actual Q4 improvement and phone verification remain separate.

Modes: `ZY_PERF_PRESSURE_ONLY=1 ZY_PERF_MODERATE_PRESSURE=1`, `ZY_PERF_SLOT_PRESSURE=1`, `ZY_PERF_IDLE_CANCEL=1`, `ZY_PERF_SOFT_FAILURE_TEST=1`. Use the pinned candidate native engine through `DSH_PREFIX`; no production configuration.
