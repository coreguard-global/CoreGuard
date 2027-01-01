# Execution Trust Architecture and Delivery Map

This document maps the requested P0–P3 plan to concrete code in this repository. It separates what is implemented and tested offline from what is not deployed or not performed.

## Delivery map

| Phase | Requirement | Implementation | Test evidence | Status |
|---|---|---|---|---|
| P0 | Atomic validate + append | `AtomicEvidenceLog.append` holds one cross-process lock across validation, duplicate detection, append and atomic replace | `core.test.mjs`; `lock-multiprocess.test.mjs` | IMPLEMENTED (offline reference) |
| P0 | Same-inode flock | `lock.mjs` starts a Python `fcntl.flock` helper on a persistent lock file; the inode is never unlinked | `same-inode flock` test asserts inode stability while contended and after handoff | IMPLEMENTED on POSIX; directory fallback elsewhere |
| P0 | Multi-process exclusion | Atomic log workers and distributed shard claims use the cross-process lock | Six worker processes append without lost updates; same-key race yields exactly one write | IMPLEMENTED (tested) |
| P0 | Full regression | Added `test/execution-trust` suite; existing Node suites run through `npm test`; Foundry suite added for `EvidenceRegistryV4` | State snapshot pins the suite total; contracts job covers Foundry | IMPLEMENTED (tested) |
| P1 | UNKNOWN reconciliation | `resolveUnknown` requires explicit decisive evidence and distinct-source quorum; `STILL_UNKNOWN` and `CONTRADICTED` stay non-success | `unknown.mjs` tests; benchmark `unknown_outcome` | IMPLEMENTED (offline reference) |
| P1 | Persistent recovery | Temp-file atomic replace plus `recoverAtomicLog`; corrupt logs fail closed | `crash_recovery` test and benchmark | IMPLEMENTED (offline reference) |
| P1 | Cryptographic authenticity | Ed25519 signatures, key registry with rotation, retirement and revocation windows | Key rotation test; tamper/signature/revocation bundle tests | IMPLEMENTED (offline reference) |
| P1 | Independent verification | Package verifier, offline CLI and standalone zero-import verifier | Standalone parity test; CLI exit-code test | IMPLEMENTED (offline reference) |
| P2 | Distributed replay | `DistributedReplayFence` writes claims to independent shards under lock; divergence/partial failure fails closed; `repair` only for same digest | Replay conflict, divergence, repair and concurrent claim tests | IMPLEMENTED as local shard-file reference; NOT a deployed consensus network |
| P2 | Distributed trusted timestamps | `timestamps.mjs`: threshold witness registry, Ed25519 receipts over checkpoint digest, freshness/expiry/deadline checks in package and standalone verifiers and both CLIs | `timestamps.test.mjs`; demo witness 2-of-3 proof; standalone parity | IMPLEMENTED as offline reference; no public witness network or transparency log |
| P2 | Security audit | Internal threat model and self-review with named open risks | `SECURITY-REVIEW.md`; adversarial tamper/replay tests | Internal self-review IMPLEMENTED; external independent audit NOT_PERFORMED |
| P3 | Commercial packaging | SDK, local HTTP API, dashboard, CLI, pilot runner, proof package builder | API test, dashboard test, pilot acceptance test, proof package test | IMPLEMENTED as offline product reference; NOT_DEPLOYED |

## Component design

### 1. Signed proof-carrying records

`records.mjs` creates four linked layers:

1. `AUTHORIZATION` — intentId, amount, asset, payee, nonce, window and policy version.
2. `EXECUTION_REQUEST` — binds `authorizationDigest`; refuses a request issued after expiry or before authorization.
3. `EXECUTION_OBSERVATION` — binds `requestDigest`; `SUCCESS` and `FAILURE` require a receipt; a missing outcome normalizes to `UNKNOWN`.
4. `UNKNOWN_STATE` and `RESOLUTION` — first-class UNKNOWN state and an explicit terminal resolution with quorum metadata.

All records are canonical-JSON signed with Ed25519. The record digest used for links excludes the signature envelope; the log entry hash covers the full signed record, sequence and previous hash.

### 2. Atomic evidence log

`AtomicEvidenceLog` stores one JSON document with an entry list. Under the cross-process lock it:

1. reads and verifies the existing chain;
2. verifies the incoming record signature against the key registry;
3. checks the idempotency key: identical payload returns `DUPLICATE_IGNORED`, a different payload throws `IDEMPOTENCY_CONFLICT`;
4. assigns sequence and previous hash, computes the entry hash and atomically replaces the log (temporary file, `fsync`, rename, directory `fsync`).

A crash leaves either the previous complete file or an orphan temporary file. `recoverAtomicLog` removes orphan temp files, verifies the committed chain and returns `CORRUPT` if the main file was damaged.

### 3. Locking

POSIX locking uses `implementations/python/execution_trust_flock.py`:

- locks a persistent lock file with `fcntl.flock(LOCK_EX)`;
- never unlinks the lock file, so waiters keep locking the same inode;
- releases in the kernel if the parent dies or closes stdin.

If Python or `fcntl` is unavailable, `lock.mjs` uses an atomic `mkdir` lock directory with an owner token and same-inode stale recovery. The fallback still provides cross-process exclusion on that machine.

### 4. UNKNOWN resolution

`resolveUnknown` is pure and deterministic:

- non-decisive candidates (including `UNKNOWN`, missing source or missing receipt) never count;
- repeated evidence from the same source counts as one distinct source;
- same-source or cross-source disagreement produces `CONTRADICTED`;
- agreement by at least `quorum` distinct sources produces `CONFIRMED_SUCCESS` or `CONFIRMED_FAILURE`;
- anything else remains `STILL_UNKNOWN`; `STILL_UNKNOWN` cannot be written as a terminal resolution.

### 5. Independent verification and trust continuity

The bundle contains entries, the public key registry and an optional signed `CONTINUITY_CHECKPOINT`. Verification checks:

- protocol shape and non-empty record list;
- exact sequence, previous-hash chain and entry hashes;
- Ed25519 signatures with key validity at each record's `issuedAt` (including retirement and revocation);
- no duplicate idempotency keys;
- proof-carrying references and field bindings;
- checkpoint signature, checkpoint head equality and protection against rollback/truncation or fork;
- optional `timestampProof`: threshold witness receipts over the checkpoint digest with distinct-witness quorum, key validity, freshness, expiry and deadline checks;
- UNKNOWN and RESOLUTION semantics, including quorum constraints.

The standalone verifier in `examples/execution-trust/verify-bundle.mjs` reimplements these checks using only `node:crypto` and `node:fs`, and tests compare its verdict to the package verifier. Timestamp proofs are implemented in `timestamps.mjs`; see [DISTRIBUTED-TIMESTAMPS.md](DISTRIBUTED-TIMESTAMPS.md).

### 6. Distributed replay boundary

`DistributedReplayFence` treats shards as independent claim files. A claim is `ACCEPTED` only after it is written to every shard under ordered locks. Subsequent identical claims are `REPLAY_DUPLICATE`, a different digest for the same intent is `CONFLICT`, missing shards are `INCONSISTENT`, and a write failure is `PARTIAL_FAILURE`. Only `ACCEPTED` allows execution. This is a local reference for the consistency boundary, not a deployed distributed system.

### 7. Product surface

- `engine.mjs` joins records, log, resolution, checkpoint and bundle export.
- `server.mjs` exposes health, status, authorize, request, observe, unknown, resolve, bundle, verify and dashboard endpoints on `127.0.0.1` by default.
- `verify-cli.mjs` verifies a bundle file offline and exits zero only for a valid bundle.
- `scripts/execution-trust-pilot.mjs` runs one bounded pilot case and writes JSON and Markdown reports.
- `benchmarks/execution-risk/run.mjs` runs deterministic risk scenarios; `results.json` is checked for drift.

## Trust boundary

- The engine trusts the caller-supplied signer to sign records; key custody is outside this package.
- The verifier trusts the public keys embedded in the bundle and the caller's pinning of the bundle digest or checkpoint when an external anchor is required.
- Timestamp verification trusts the witness registry supplied by the verifier operator. External registry pinning is required to resist embedded-registry substitution; witness independence and verifier clock accuracy are operational controls.
- The local API has no authentication layer and is not intended for public exposure as-is.
- No component broadcasts transactions or calls an RPC endpoint.
