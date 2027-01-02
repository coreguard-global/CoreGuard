# Technical Proof Package

This package is the reproducible technical evidence for the Execution Trust reference implementation. It is **source and offline evidence only**: `networkCall: NOT_PERFORMED`, `deployment: NOT_DEPLOYED`, `externalAudit: NOT_PERFORMED`.

## What is included

| Artifact | Location | What it proves |
|---|---|---|
| Execution Trust package and tests | `packages/execution-trust`, `test/execution-trust` | Guards, fees/replay-adjacent invariants for the trust layer, UNKNOWN handling, recovery, signatures, replay fence, API and product packaging |
| Adversarial verification tests | `test/execution-trust/adversarial.test.mjs` | Signed request/resolution/schema/key-status attacks, malformed signatures, duplicate keys, required-flock fail-closed, fallback concurrency, shard alias/corruption, invalid UNKNOWN quorum, corrupt log and HTTP abuse |
| EvidenceRegistryV4 fuzz/invariant tests | `test/contract/EvidenceRegistryV4.invariant.t.sol` | Guards, exact fees and replay resistance on V4, source only |
| Risk benchmark | `benchmarks/execution-risk/run.mjs` and `results.json` | Deterministic outcomes for replay, stale authorization, UNKNOWN, crash recovery and tamper/rollback |
| Pilot runner | `scripts/execution-trust-pilot.mjs` | Offline acceptance run over one payment-assurance scenario |
| Distributed timestamps | `packages/execution-trust/timestamps.mjs`, `test/execution-trust/timestamps.test.mjs` | Threshold witness receipts over the continuity checkpoint digest, freshness/expiry/deadline checks, package/standalone parity |
| Independent verifier | `examples/execution-trust/verify-bundle.mjs` | Zero-import offline re-verification of a bundle, including optional timestamp proof |
| Proof package builder | `scripts/execution-trust-proof.mjs` | Produces hashed `benchmark.json`, `pilot-report.json` and `manifest.json` |
| Prepared pilot evidence | `docs/execution-trust/pilot-evidence/` | Complete signed bundle, 14/14 acceptance report, three verifier transcripts and SHA-256 manifest for the synthetic reference case |
| Pilot evidence verifier | `examples/execution-trust/verify-pilot-evidence.mjs` | Checks artifact digests, bundle validity, report readiness, boundaries, transcript parity, case digest and secret absence offline |

## Measured offline results

The committed benchmark result at `benchmarks/execution-risk/results.json` reports all deterministic scenarios passing: replay/conflict, stale authorization, UNKNOWN outcome, crash recovery, and tamper/rollback detection. Run with drift checking:

```text
$ node benchmarks/execution-risk/run.mjs --check
```

The pilot runner returns `PILOT_REPORT_READY` when every acceptance check passes: UNKNOWN never defaults to success, evidence quorum resolves, replay is ignored, conflicting replay is rejected, stale authorization is rejected, the bundle verifies, the independent verifier matches, and tampering is detected.

```text
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out <report-dir>
```

Build the hashed proof package into a chosen directory:

```text
$ node scripts/execution-trust-proof.mjs --out var/execution-trust-proof
```

The manifest includes SHA-256 digests of its two JSON artifacts and of the source files used. It is deterministic for the same tree; no timestamps are embedded.

## Foundry contract proof

`test/contract/EvidenceRegistryV4.invariant.t.sol` adds:

- stateful invariants over the handler contract (`targetContracts()` pins the fuzzer to the handler): write-once intents/proofs, zero-sentinel rejection, treasury-equals-fee ledger;
- fuzz tests for intent replay with a different commitment, proof replay with a different payload, exact-fee rule including `feeWei == 0`, withdrawal authority and recipient guards, cross-chain replay, and bounded result codes.

Reproduce:

```text
$ forge test --match-path "test/contract/*"
```

The Node proof-package builder does not execute `forge`; it records the suite path and reproduce command. Foundry results are produced by the local or CI contracts job.

## Full Node regression

```text
$ npm test
```

The state snapshot pins the full Node suite count and the boundary audit result. If the suite count changes, run `node scripts/current-state.mjs --write --tests <count>` followed by `node scripts/state-repin.mjs --write` as described by the repository tooling.

## Limits and honest interpretation

- A passing technical proof means the specified invariants and scenarios passed on the tested tree. It does not prove the absence of all defects.
- The risk benchmark is an offline reference benchmark. It does not benchmark blockchains, RPC providers or third-party vendors.
- `VERIFIED` means the evidence chain is internally valid. It is not a claim that a payment is safe, settled or legally enforceable.
- Distributed timestamps are an offline threshold-witness reference. No public witness network or transparency log is operated, and witness registry pinning and verifier clock accuracy remain operational controls.
- No independent third-party security audit has been performed. See [SECURITY-REVIEW.md](SECURITY-REVIEW.md).
