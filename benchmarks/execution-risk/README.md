# Execution Risk Benchmark

A deterministic, offline benchmark for the controls in `packages/execution-trust`.

## Fairness and reproducibility

- All scenarios run locally with fixed integer timestamps and fresh temporary directories.
- No network, no RPC and no deployed contract is used.
- The output is pure data with no timestamps or random identifiers, so repeated runs are byte-identical.
- `results.json` is the committed reference output; the test suite and `--check` fail on drift.

## Scenarios

| Scenario | What it measures |
|---|---|
| `replay_and_conflict` | Identical replay ignored, conflicting signed payload rejected, distributed fence accepts once then blocks duplicate and conflict |
| `stale_authorization` | Request after authorization expiry is refused by name and not written |
| `unknown_outcome` | No evidence, below-quorum evidence and conflicting evidence never become success; distinct quorum resolves explicitly |
| `crash_recovery` | Orphan temp file cleaned, intact chain recovered, append works after recovery |
| `tamper_and_rollback` | Valid bundle verifies; modified record and truncated checkpoint bundle are rejected |

## Run

```text
$ node benchmarks/execution-risk/run.mjs
$ node benchmarks/execution-risk/run.mjs --check
$ node benchmarks/execution-risk/run.mjs --out benchmarks/execution-risk/results.json
```

## Limits

This is a reference benchmark for correctness properties under offline scenarios. It is not a throughput benchmark, not a blockchain comparison and not a third-party vendor evaluation. Results are reproducible from the committed tree.
