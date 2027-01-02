# Independent Verification Kit

The goal is simple: a counterparty, auditor or engineer outside CoreGuard can verify an evidence bundle without trusting a CoreGuard service.

## Tools

1. **Standalone verifier** — `examples/execution-trust/verify-bundle.mjs`. It imports only Node built-ins (`node:crypto`, `node:fs`) and contains its own canonical JSON, Ed25519 verification, chain checks, continuity checkpoint checks, proof-carrying binding checks and witness timestamp proof checks. An auditor can copy this one file and run it offline.
2. **Package verifier CLI** — `packages/execution-trust/verify-cli.mjs`. It uses the package implementation and is useful inside the repository.
3. **Pilot evidence verifier** — `examples/execution-trust/verify-pilot-evidence.mjs`. It checks a complete pilot evidence directory: artifact SHA-256 digests, bundle validity through the standalone verifier, report readiness, declared boundaries, transcript parity, case digest and absence of private key material. It uses only Node built-ins and the standalone verifier.
4. **Public key registry** — included in every bundle as `keyRegistry` with key status, validity window, retirement and revocation metadata.

## How an external engineer verifies a bundle

```text
$ node examples/execution-trust/verify-bundle.mjs --bundle bundle.json
```

Exit code `0` means every check passed and the JSON result has `verdict: "VALID_EVIDENCE_CHAIN"`. Exit code `1` means at least one check failed and the `errors` array names the failure codes.

To verify a bundle with a distributed witness timestamp proof, add the timestamp flags. `--witness-registry` overrides the registry embedded in the proof and should point to the verifier operator's pinned registry file:

```text
$ node examples/execution-trust/verify-bundle.mjs --bundle timed-bundle.json \
    --require-timestamp --witness-registry witness-registry.json \
    --now 1700000050 --deadline 1700000050 --required 2 --max-clock-skew 60
```

`--require-timestamp` fails a bundle without a proof. `--now` and `--deadline` are Unix seconds. The same flags exist on `packages/execution-trust/verify-cli.mjs` and in `verifyBundle(bundle, options)` / `verifyBundleStandalone(bundle, options)`.

To verify a complete prepared pilot evidence package, run the offline package verifier:

```text
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
```

Exit code `0` means every package check passed and the JSON result has `verdict: "VALID_PILOT_EVIDENCE_PACKAGE"`. The command is read-only and performs no network call.

The package CLI has the same verdict semantics:

```text
$ node packages/execution-trust/verify-cli.mjs --bundle bundle.json
```

## What is checked

| Check | Failure examples |
|---|---|
| Bundle shape | Wrong protocol/version, missing records, empty bundle |
| Sequence and chain | Sequence gap, previous-hash mismatch, entry-hash mismatch |
| Signatures | Missing signature, invalid signature, unknown key, revoked key, key not yet valid, expired key, retired key used after retirement |
| Replay resistance | Duplicate idempotency key inside the bundle |
| Proof-carrying binding | Request not bound to its authorization digest, amount/asset/payee/intent mismatch, expired authorization at request time, observation not bound to request |
| Evidence requirement | `SUCCESS` or `FAILURE` observation without a receiptId |
| UNKNOWN semantics | Unknown record claiming another outcome, resolution of a non-unknown target, resolution below quorum, invalid resolution state |
| Trust continuity | Missing checkpoint signature, checkpoint head mismatch, bundle truncated below checkpoint count, genesis mismatch |
| Distributed timestamp | Missing proof when required, checkpoint digest/head mismatch, duplicate or unknown witness, invalid signature, revoked/retired/expired witness key, quorum below threshold, future-dated or expired proof, missed deadline |

## Bundle shape

A bundle is a JSON object:

- `protocol`: `CG-ET/1:BUNDLE`
- `version`: `1`
- `keyRegistry`: public keys and status metadata
- `records`: ordered log entries, each with `seq`, `previousHash`, `record` and `entryHash`
- `checkpoint`: optional signed continuity checkpoint with `count`, `seq`, `head` and signature
- `timestampProof`: optional `CG-ET/1:TIMESTAMP-PROOF` witness threshold proof over the checkpoint digest, with witness receipts and witness registry snapshot

The evidence log is not required to verify the bundle. The verifier never calls an RPC, a CoreGuard API or any other network endpoint.

## What the verifier does not prove

- It does not prove the signing key belongs to the claimed real-world organization. That requires an external identity or key-pinning step by the verifier's operator.
- It does not prove a payment is safe, final or settled. `VERIFIED != SAFE`.
- It does not judge the quality of the underlying evidence sources beyond the declared quorum rules for explicit resolutions.
- It verifies the bundle as presented. If the operator needs freshness or anti-rollback against a previously seen state, they must pin the last accepted checkpoint digest or witness registry externally.
- A timestamp proof proves that distinct registered witness keys signed the checkpoint digest within the stated time window under the verifier's clock assumptions. It does not prove the witnesses are independent in reality; that is a governance choice by the verifier operator.

## Suggested external pinning step

For a stronger audit, the independent party records the checkpoint digest out-of-band at a known time, or requires a witness timestamp proof from a pinned witness registry. Later verification compares the new bundle checkpoint to the pinned digest or verifies the threshold receipt set, and rejects a checkpoint that goes backwards, forks, expires or misses its deadline. The bundle verifier checks internal consistency; external pinning and witness timestamp verification close the remaining freshness gap. See [DISTRIBUTED-TIMESTAMPS.md](DISTRIBUTED-TIMESTAMPS.md).
