# Security Review — Internal Self-Assessment

**Status:** internal threat model and self-review IMPLEMENTED. Independent third-party security audit **NOT_PERFORMED**. No certification is claimed. No deployment or broadcast was performed.

## Scope

This review covers the new offline reference package `packages/execution-trust`, its tests, the standalone verifier, the local API server, the pilot runner and the Foundry V4 tests. It does not cover unrelated repository surfaces or production infrastructure that does not exist in this package.

## Assets and trust boundaries

| Asset | Trusted by | Boundary |
|---|---|---|
| Signing material | Record signer | Held outside the verifier; never serialized into bundles or logs by this package |
| Public key registry | Verifier | Embedded in bundle; external pinning/identity issuance is the verifier operator's responsibility |
| Evidence log | CoreGuard engine and any reader | Local JSON file protected by atomic replace and cross-process lock |
| Evidence bundle | External verifier | Self-contained JSON; verifier uses only `node:crypto` and `node:fs` |
| Local HTTP API | Local operator | Binds to `127.0.0.1` by default; no authentication layer |

## Threat model and controls

| Threat | Control in this package | Test evidence | Residual risk |
|---|---|---|---|
| Forged record / altered field | Ed25519 signature over canonical JSON | `SIGNATURE_INVALID` cases in `core.test.mjs`; bundle tamper test | Caller must protect signing material |
| Replay of an already accepted write | Idempotency key checked under lock; identical payload ignored, conflicting payload refused | atomic log duplicate/conflict test; multi-process same-key race test | Cross-system replay needs external sharing of the fence |
| Cross-chain or cross-context signature reuse | Records bind intent, request and observation digests; V4 contract domain binds chainId and verifyingContract | V4 fuzz `signatureCannotReplayAcrossChainId`; binding tests | External systems must include their own domain fields |
| Stale authorization | Request refuses `issuedAt > expiresAt` or before authorization | stale authorization test; pilot and benchmark scenarios | Clock source correctness is a caller responsibility |
| UNKNOWN treated as success | Missing outcome normalizes to UNKNOWN; resolver requires explicit distinct-source quorum; timeout absent as success path | UNKNOWN tests; benchmark `unknown_outcome` | Evidence source honesty is an operational control |
| Same-source ballot stuffing | Resolver counts distinct sources, not raw candidates | duplicate same-source test remains `STILL_UNKNOWN` | Source identity must be authenticated outside this reference |
| Conflicting evidence | Any success/failure disagreement becomes `CONTRADICTED` | resolver and API tests | Resolution policy for contradictions is operational |
| Duplicate or conflicting resolution | Resolution must bind unknown digest; terminal state required; idempotency key prevents silent overwrite | resolution tests and bundle checks | Caller must not create a second key for the same unknown blindly |
| Truncated or rolled-back log | Signed continuity checkpoint with count/head; bundle verification compares checkpoint | rollback and fork tests; benchmark `tamper_and_rollback` | Freshness requires external checkpoint pinning |
| Torn write / crash residue | Atomic temp file + `fsync` + rename; recovery removes orphan temp files | crash recovery test and benchmark | File system durability depends on OS/drive honoring fsync |
| Corrupted main log | Append and read refuse corrupt chain; recovery returns CORRUPT fail closed | corrupt log test | Manual forensic recovery is outside scope |
| Lock stealing / stale lock race | Persistent lock file held by POSIX `flock`; inode never unlinked; directory fallback uses owner token and same-inode stale recovery | same-inode flock test; six-worker multi-process test | On non-POSIX fallback, stale timeout policy must match operations |
| Partial distributed claim | Shard fence accepts only when all shards written; divergence is `INCONSISTENT`; repair only for agreeing digest | divergence, repair and concurrent tests | Shards are local files, not a consensus network with Byzantine fault tolerance |
| Key rotation abuse | Old key accepted only before retirement; revoked key always refused; key validity checked at `issuedAt` | key rotation and revocation tests | Revocation propagation and key registry distribution are operational |
| Key leakage in logs/bundles | Public key only exported; signing material stays in closure/KeyObject; boundary audit scans secrets | proof/bundle shape; boundary audit run in CI | Application code outside this package must follow same discipline |
| HTTP body abuse | 1 MB body limit; invalid JSON returns 400; no stack traces | API test invalid JSON and 404 | No auth/rate limiting; not for public exposure |
| Claim inflation | Explicit `VERIFIED != SAFE` boundary; `networkCall: NOT_PERFORMED`; `NOT_DEPLOYED`; external audit status | boundary audit; documentation and report fields | Human review remains necessary for external materials |

## Security properties verified by tests

1. Records are signed and signatures bind every canonical field.
2. Key rotation preserves old records only before retirement; revocation fails closed.
3. Atomic log append is validate-then-write under one cross-process lock; no lost updates in multi-process test.
4. Duplicate idempotency keys never create a second record; conflicting signed payloads are refused.
5. UNKNOWN never becomes success by default, by timeout or below quorum.
6. Evidence bundles reject tampering, truncation, checkpoint forks and broken references.
7. Standalone verifier agrees with package verifier on valid and adversarial bundles.
8. Crash recovery removes orphan temp files and fails closed on corrupt logs.
9. Distributed replay fence fails closed on divergence and concurrent conflicting claims.
10. Foundry V4 fuzz/invariant tests cover guard, exact-fee and replay rules without deploying.

## Open security work before production

- Independent third-party security audit and remediation record. **NOT_PERFORMED.**
- HSM/KMS-backed key custody, rotation ceremony and access-control policy. **NOT_BUILT.**
- Production authentication, authorization, rate limiting and TLS for any hosted API. **NOT_BUILT.**
- External checkpoint anchoring or transparency-log publication to strengthen freshness. **NOT_BUILT.**
- Load, soak and fault-injection testing on production filesystem and process model. **NOT_BUILT.**
- Multi-organization distributed replay with Byzantine fault assumptions. **NOT_BUILT**; current fence is a local reference.
- Formal verification of the atomic log state machine and contract invariants beyond tests. **NOT_PERFORMED.**

## Non-claims

- This self-review is not an audit.
- Passing tests do not prove absence of defects.
- A valid bundle does not mean a transaction is safe, final or settled.
