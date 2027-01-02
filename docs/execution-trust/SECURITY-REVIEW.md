# Security Review — Internal Self-Assessment

**Status:** internal threat model and self-review IMPLEMENTED. Independent third-party security audit **NOT_PERFORMED**. No certification is claimed. No deployment or broadcast was performed.

## Scope

This review covers the new offline reference package `packages/execution-trust` (including `timestamps.mjs`), its tests, the standalone verifier, the local API server, the pilot runner and the Foundry V4 tests. It does not cover unrelated repository surfaces or production infrastructure that does not exist in this package.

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
| Corrupted main log | Append and read refuse corrupt chain; recovery returns CORRUPT fail closed | corrupt log test; adversarial append/recovery test | Manual forensic recovery is outside scope |
| Signed request breaks authorization binding | Package verifier checks request-vs-authorization binding independently of observation presence; standalone verifier enforces the same binding, expiry and window rules | `test/execution-trust/adversarial.test.mjs` (signed amount/payee/expired request attacks) | Request signer trust still depends on key custody |
| Signed resolution breaks unknown binding or quorum | Both verifiers require resolution fields, unknown intent/request match, and quorum counts; standalone verifier parity is tested | `test/execution-trust/adversarial.test.mjs` (resolution intent/request/quorum forgery) | Candidate source identity is an operational control |
| Schema or key status downgrade | Both verifiers require the record schema and a valid key lifecycle status; malformed signatures and duplicate idempotency keys fail closed | `test/execution-trust/adversarial.test.mjs` (schema, key status, malformed signature, duplicate-key bundles) | Bundle key registry authenticity remains the verifier operator's pinning responsibility |
| Lock silently downgrades when flock is required | `COREGUARD_REQUIRE_FLOCK=1` refuses directory fallback when the helper is missing; fallback still serializes concurrent writers when explicitly allowed | `test/execution-trust/adversarial.test.mjs` (missing-helper and fallback multi-process tests) | Operators must set `COREGUARD_REQUIRE_FLOCK=1` and monitor helper availability |
| Shard path alias or corrupt shard accepted | Fence normalizes shard paths before duplicate rejection; corrupt shards fail with `SHARD_CORRUPT`; duplicate claims return `INCONSISTENT` | `test/execution-trust/adversarial.test.mjs` (alias, duplicate-claim, corrupt-shard tests) | Symlink aliases at OS level remain an operational filesystem concern |
| Lock stealing / stale lock race | Persistent lock file held by POSIX `flock`; inode never unlinked; directory fallback uses owner token and same-inode stale recovery | same-inode flock test; six-worker multi-process test | On non-POSIX fallback, stale timeout policy must match operations |
| Partial distributed claim | Shard fence accepts only when all shards written; divergence is `INCONSISTENT`; repair only for agreeing digest | divergence, repair and concurrent tests | Shards are local files, not a consensus network with Byzantine fault tolerance |
| Key rotation abuse | Old key accepted only before retirement; revoked key always refused; key validity checked at `issuedAt` | key rotation and revocation tests | Revocation propagation and key registry distribution are operational |
| Key leakage in logs/bundles | Public key only exported; signing material stays in closure/KeyObject; boundary audit scans secrets | proof/bundle shape; boundary audit run in CI | Application code outside this package must follow same discipline |
| HTTP body abuse | 1 MB body limit; invalid JSON returns 400; no stack traces | API test invalid JSON and 404 | No auth/rate limiting; not for public exposure |
| Witness quorum spoofing (one operator fills the quorum) | `WitnessRegistry` rejects duplicate `witnessId`, `keyId` and `publicKey`; verification counts distinct accepted witnessIds and rejects duplicate receipts | `timestamps.test.mjs` duplicate-witness, duplicate-registry and duplicate-receipt tests | Witness independence remains an operational control |
| Stale, future or expired timestamp proof | Proof and receipts bind `issuedAt`/`expiresAt`; verifier checks future skew, expiry and optional deadline | `timestamps.test.mjs` future, expired and missed-deadline tests | Verifier clock accuracy must be monitored |
| Revoked, retired or expired witness key | Receipt signature is verified with key validity at receipt `issuedAt`; revoked keys always fail | `timestamps.test.mjs` revoked/retired/expired witness tests | Witness registry distribution and revocation propagation are operational |
| Embedded witness registry substitution | Verifier accepts an external `witnessRegistry` / `--witness-registry` override; tampered receipts fail signature check | `timestamps.test.mjs` external registry and tamper tests | Verifier operator must pin the registry out of band for a strong trust root |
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
11. Signed request, resolution, schema, key-status, malformed-signature and duplicate-key bundle attacks are rejected by both package and standalone verifiers.
12. `COREGUARD_REQUIRE_FLOCK=1` cannot silently fall back to directory locking; explicit fallback still serializes concurrent processes.
13. Distributed replay fence rejects aliased shard paths, duplicate shard claims and corrupt shards.
14. Threshold witness timestamp proofs bind the exact checkpoint digest, require distinct valid witnesses, and fail closed on duplicate, tampered, revoked, expired, future-dated or late proofs; package and standalone verifiers agree.

## Adversarial pass (internal, pre-audit)

An internal adversarial test pass on `test/execution-trust/adversarial.test.mjs` found and fixed: package verifier request-binding bypass when observation was absent, standalone verifier parity gaps (resolution bindings, record schema/fields, key status), `COREGUARD_REQUIRE_FLOCK=1` bypass on missing Python helper, and shard path alias acceptance. Additional tests cover malformed signatures, duplicate idempotency keys, invalid UNKNOWN quorum values, corrupt on-disk logs, oversized HTTP bodies and prototype-pollution payloads. These are internal tests, not an independent audit; the external audit is **NOT_PERFORMED**.

## Open security work before production

- Independent third-party security audit and remediation record. **NOT_PERFORMED.**
- HSM/KMS-backed key custody, rotation ceremony and access-control policy. **NOT_BUILT.**
- Production authentication, authorization, rate limiting and TLS for any hosted API. **NOT_BUILT.**
- Public transparency-log publication and a production distributed witness service. **NOT_BUILT.** Offline threshold-witness checkpoint timestamp verification is **IMPLEMENTED** as an offline reference in `timestamps.mjs`; external witness operation and registry pinning are operational responsibilities.
- Load, soak and fault-injection testing on production filesystem and process model. **NOT_BUILT.**
- Multi-organization distributed replay with Byzantine fault assumptions. **NOT_BUILT**; current fence is a local reference.
- Formal verification of the atomic log state machine and contract invariants beyond tests. **NOT_PERFORMED.**

## Non-claims

- This self-review is not an audit.
- Passing tests do not prove absence of defects.
- A valid bundle does not mean a transaction is safe, final or settled.
