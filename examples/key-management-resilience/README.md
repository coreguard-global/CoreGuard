# CoreGuard Key Management & Resilience Reference v0.1

**Status:** LOCAL / OFFLINE / SYNTHETIC REFERENCE — BUILT and TEST_EXECUTED.  
**Production status:** HOLD. This package is **not** a production HSM, **not** a certified or cloud KMS, **not** a production multi-region HA deployment, and **not** independently security-audited.

This package tests one engineering question in a form a reviewer can rerun:

> When an action is authorized, can the system show that the action which happened was the exact action that was authorized — even across key rotation, key revocation, process restart, replayed requests, state-store failure, clock failure, missing readback and two simulated regions?

It answers that question with local code, local keys and simulated failure. It does not claim production readiness, a real HSM trust anchor, a live multi-region SLA, funding, a customer or an endorsement.

## What is implemented

| Component | File | What it does | Honest boundary |
|---|---|---|---|
| Provider interface | `provider-interface.mjs` | Shared method contract, `KeyProvider`, `assertKeyProvider`, explicit error codes | Interface only; no vendor adapter |
| Local key provider | `local-provider.mjs` | `createKey`, `getKey`, `getPublicKey`, `listKeys`, `rotateKey`, `revokeKey`, `sign`, `verify`, `wrapKey`, `unwrapKey`; AES-256-GCM encrypted local keystore | Software keys in a local file; master key comes from the caller; not an HSM |
| SoftHSM2 / PKCS#11-shaped adapter | `softhsm-pkcs11-provider.mjs` | Same provider contract methods; PKCS#11-shaped backend port; in-process simulation backend; passes lifecycle tests | **SIMULATION only.** Not a physical HSM. No native PKCS#11 binding is bundled. A real SoftHSM2 token has not been executed here |
| Envelope encryption | `envelope-encryption.mjs` | Per-message AES-256-GCM data key wrapped by the provider; context binding; tamper detection | Local reference; no key custody hardware |
| Signing service | `signing-service.mjs` | Canonical JSON, SHA-256 payload digest, Ed25519 receipts with `keyId`, `keyVersion`, algorithm and verification metadata; strict verifier; fail-closed clock and audit | Local signed-receipt shape; not AIGov runtime integration |
| Resilience | `resilience.mjs` | Region node, two-region gateway, replay fence over durable shards + anchor, stale-region detection, independent readback check | Simulated regions in local files; not consensus, not HA |
| Cross-process worker | `region-worker.mjs` | Opens the encrypted keystore in a separate OS process, verifies an authorization, claims replay, signs an execution receipt | Local process test harness only |
| Audit sink | `audit-log.mjs` | Append-only JSONL lifecycle/sign/wrap events without secret material | Local evidence file; not a tamper-evident audit service |
| Offline demo | `demo.mjs` | Three-minute synthetic commercial story with 12 checks | Synthetic data only; no live funds, network or customer data |

## Architecture

```text
Caller / Agent
   |
   |  authorization receipt + requested payload
   v
CoreGuard Execution Gateway (submitToRegions)
   |                         |
   v                         v
Region A (local)          Region B (local)
  - authorization verify    - authorization verify
  - payload binding         - payload binding
  - Signing Service         - Signing Service
  - replay fence            - replay fence
  - execution receipt       - execution receipt
   \                         /
    \___ both must ALLOW ___/
              |
              v
        ALLOW or HOLD (fail closed)

Independent readback (checkReadback)
  authorized payload  vs  observed external effect
  -> READBACK_MATCH | READBACK_MISSING | EFFECT_MISMATCH
```

### Key lifecycle

- `createKey` creates version 1. Signing keys are Ed25519; envelope keys are 32-byte AES-256 keys.
- Private/key material is encrypted in the local keystore with AES-256-GCM under a caller-supplied 32-byte master key. There is **no private-key export method** and public metadata never includes wrapped or raw private material.
- `rotateKey` retires the active version and creates the next version under the same `keyId`. New signatures and new wraps use the active version. Old receipts and old envelopes still verify/decrypt as `RETIRED`.
- `revokeKey` permanently blocks signing, wrapping, unwrapping and verification (`KEY_REVOKED`).
- Wrong master key, malformed keystore, wrong provider id, tampered ciphertext, audit-sink failure and keystore write failure fail closed with explicit codes.

### Receipt verification

A signed receipt binds:

- `schema = coreguard.signed-receipt/1`
- `receiptType` (`AUTHORIZATION_RECEIPT` or `EXECUTION_RECEIPT`)
- canonical `payload` and `payloadDigest` (`sha256:` over canonical JSON)
- `keyId`, `keyVersion`, `algorithm = Ed25519`, `issuedAt`
- `verification` (`method`, `keyId`, `keyVersion`, `algorithm`, `publicKeyPem`)
- `signature` (base64 Ed25519)

The verifier rejects unknown fields, wrong schema/type/algorithm, payload or digest changes, key-id/version mismatch, public-key mismatch, revoked keys, unknown keys, malformed signatures and non-ASCII signatures with deterministic codes. **Regression:** a non-ASCII signature once risked a `TypeError`; it now returns `RECEIPT_SIGNATURE_INVALID` and is covered by tests.

### Replay and multi-region simulation

`DistributedReplayFence` from `packages/execution-trust/distributed-replay.mjs` records each accepted `(requestId, payload digest)` claim in durable shard files and an optional anchor. The gateway:

1. verifies the authorization receipt and binds it to the exact request payload;
2. signs an execution receipt using the active key version;
3. claims the replay fence independently in each simulated region;
4. releases `ALLOW` only if both regions independently return `ALLOW`.

If one region is stale (its state was wiped) and would accept a duplicate while the other holds `DUPLICATE_CLAIM`, the gateway returns `HOLD` / `REGION_DISAGREEMENT`. It never copies signing private keys between regions; each region uses the same local provider in this simulation, and real multi-region revocation/key distribution is explicitly out of scope.

## Security boundary matrix

| Control | Implemented here | Not implemented / not proven |
|---|---|---|
| Key non-exportability | No private export API; private material stays inside the provider object and encrypted keystore | Software keys still exist in process memory while in use; not hardware-protected |
| HSM / PKCS#11 | PKCS#11-shaped adapter with an in-process simulation backend; passes the provider lifecycle tests | **No physical HSM. No real SoftHSM2 token was run.** SoftHSM2 is software simulation, not hardware; a native PKCS#11 binding is not bundled |
| Cloud KMS / OpenBao | Provider contract can be implemented by an adapter | No OpenBao or cloud adapter shipped here |
| Key rotation | Versioned rotate with historical verification | No automated rotation schedule or cross-region propagation |
| Key revocation | Fail-closed local revoke | No distributed revocation propagation or incident workflow |
| Envelope encryption | AES-256-GCM data key wrapped by provider | Local software KEK; no attested hardware root |
| Receipt integrity | Canonical JSON + Ed25519 + metadata binding | No independent third-party audit of this package |
| Replay protection | Durable shards + anchor across restart and processes | Local files; not a consensus protocol or WAN replication |
| Multi-region HA | Two simulated regions with both-must-allow policy | **Not** production HA, failover, quorum consensus or SLA |
| State-store failure | Missing/unwritable store returns `HOLD` / `STATE_STORE_UNAVAILABLE` | No automatic repair/reconciliation service |
| Clock failure | Clock error returns `HOLD` / `CLOCK_UNAVAILABLE`; no signing | No trusted time source or clock-skew monitoring |
| Audit | Local JSONL lifecycle events without secret payloads | Not tamper-evident, not centralized, not independently audited |
| Independent readback | Separate function compares authorized payload and observed effect | The observed effect is supplied input; no live payment/chain readback adapter |
| Production operations | None claimed | No SLA, monitoring, on-call, disaster recovery, backups, incident response, contracts or audit |

## Failure-injection report

Each row states what happened, why, the evidence to inspect, and what was not proven. All cases are synthetic/local.

| Case | What happened | Why | Evidence | What this does NOT prove |
|---|---|---|---|---|
| Authorization valid + key revoked | `HOLD` / `KEY_REVOKED` in both regions; no replay claim written | Authorization verification checks key status before payload binding/claim | Test `authorization valid but key revoked holds and leaves replay state untouched`; demo check 12 | Revocation propagation across real regions or incident timing |
| Authorization valid + rotated key | Old authorization verifies as `RETIRED`; action receipts are signed with key version 2 and verify as `ACTIVE` | Rotation retires v1 and keeps historical public metadata | Test `authorization valid with rotated key...`; demo check 11 | Automatic rotation policy, HSM-backed rotation or cross-region key sync |
| Receipt replay after process restart | New region objects and a separate process return `HOLD` / `DUPLICATE_CLAIM` | Durable shard + anchor retain the earlier claim; replay fence checks before allowing execution | Tests `duplicate request across two simulated regions and after restart holds`, `cross-process replay protection...`; demo check 8 | WAN durability, consensus, backup restore or Byzantine shard behavior |
| Duplicate request across two simulated regions | Second gateway submission returns `HOLD` / `DUPLICATE_CLAIM`; changed payload with same request id returns `HOLD` / `REPLAY_CONFLICT` | Both region fences hold the original `(requestId, digest)` claim | Same replay tests; demo check 8 | True multi-region latency, partition behavior or production failover |
| State-store unavailable | `HOLD` / `STATE_STORE_UNAVAILABLE`; no local claim recorded; gateway holds with `REGION_DISAGREEMENT` if the other region would allow | Filesystem/lock failure is caught and mapped to a fail-closed code | Test `state-store unavailable holds with STATE_STORE_UNAVAILABLE` | Durable storage, real disk failure recovery, quorum with unavailable nodes |
| Clock source unavailable | `HOLD` / `CLOCK_UNAVAILABLE` at signing stage; no replay claim files created | `issuedAt` requires a finite numeric clock; missing/invalid clock throws before signing | Tests `clock source unavailable fails closed at signing time`, `clock source unavailable in a region holds at signing stage` | Trusted time, NTP failure, clock skew or time-attestation |
| Receipt valid + external readback missing | `HOLD` / `READBACK_MISSING` | Readback check requires an observed effect; a valid receipt alone never proves an effect | Test `independent readback checks...`; demo check 4 | A live external reader/chain adapter |
| Receipt valid + observed effect differs from authorized payload | `HOLD` / `EFFECT_MISMATCH` | Canonical payload digests of authorized payload and observed effect differ | Test `independent readback checks...`; demo check 5 | Real settlement finality or on-chain/payment reconciliation |
| Stale region after state loss | Duplicate returns `HOLD` / `REGION_DISAGREEMENT`; a subsequent replay returns `DUPLICATE_CLAIM` | Region A retains the claim; wiped region B would re-accept, so the gateway refuses ALLOW | Test `stale region after state loss cannot make a duplicate request ALLOW`; demo check 10 | That the gateway detects arbitrary state loss for brand-new requests without explicit continuity evidence |
| Payload changed after approval | `HOLD` / `AUTHORIZED_PAYLOAD_MISMATCH`; replay state is not consumed | Gateway compares authorization payload digest with the requested payload before signing/claiming | Test `payload changed after approval holds and does not consume replay state` | User-interface approval binding or human intent semantics |

## Three-minute commercial demo script

The offline demo runs in under a second with Node built-ins only. A presenter can narrate it in three minutes:

1. **0:00–0:30 — Problem.** "The governance verdict said ALLOW; how do we know the executed action equals the authorized action?"
2. **0:30–1:10 — Valid action.** A signed authorization for a synthetic invoice payload passes both simulated regions; each returns an execution receipt.
3. **1:10–1:50 — Fail closed.** A changed amount, a missing authorization, a missing readback, a mismatched readback and a revoked key all return `HOLD`.
4. **1:50–2:25 — Restart, replay, stale state.** A restart and a separate OS process still reject the duplicate; a wiped region cannot make a duplicate ALLOW.
5. **2:25–2:55 — Rotation and envelope encryption.** The old receipt remains verifiable as `RETIRED`; new signatures use version 2; envelope encryption round-trips.
6. **2:55–3:00 — Boundary.** "This is a local synthetic reference. Production HSM/KMS, real multi-region HA and an independent audit remain open and are not claimed."

Run it offline:

```text
$ node examples/key-management-resilience/demo.mjs
```

Run the focused tests:

```text
$ node --test test/integrations/key-management-resilience.test.mjs
$ node --test test/integrations/key-management-softhsm-adapter.test.mjs
```

## Re-run and verify

All commands run offline from the repository root with Node built-ins; no network call, no paid service and no Go toolchain are needed for this package.

```text
$ node examples/key-management-resilience/demo.mjs
$ node --test test/integrations/key-management-resilience.test.mjs
```

The demo prints 12 checks and ends with `Production approval: NOT_CLAIMED. Production status: HOLD.` The test file covers provider contract, lifecycle, rotation, revocation, non-exportability, encrypted persistence, wrong/tampered keystore, write failure, audit sink, envelope encryption, receipt metadata and tampering, non-ASCII signature regression, clock failure, payload binding, replay across restart and processes, duplicate across simulated regions, stale-region disagreement, state-store failure, readback missing/mismatch and cross-process worker behavior.

## Production gaps (honest)

| Gap | Status | What would close it |
|---|---|---|
| Production KMS/HSM | Not production-ready | Real HSM or cloud KMS/OpenBao adapter, key ceremony, access controls, audit integration and independent review |
| Production multi-region HA | Not proven | Two independently operated regions, replication/consensus, failover drills, monitoring and SLA |
| SoftHSM2 PKCS#11 adapter | Simulation adapter built and tested; real SoftHSM2 not executed | Run the adapter against a real SoftHSM2 token with a native PKCS#11 binding, then document token initialization, PIN handling, object attributes and non-exportability. SoftHSM2 is still software simulation, not a physical HSM |
| OpenBao Transit adapter | Not built | Self-hosted OpenBao evaluation with policy, seal/unseal and backup tests; not an HSM guarantee |
| Independent security audit | Not performed | Third-party review of code, key custody and operational controls |
| Commercial traction | Not established | A paid pilot with agreed scope and acceptance criteria; this package is engineering evidence, not a customer or funding commitment |
| Enterprise operations | Open work | SLA, monitoring, incident response, backups, disaster recovery, contracts and support |

## Related public record

The earlier AIGov synthetic reference bundle was reviewed and merged in `AIGovDev/aigov-integrations#18`. CoreGuard records that review with explicit claim boundaries in [docs/execution-trust/AIGOV-REFERENCE-INTEGRATION.md](../../docs/execution-trust/AIGOV-REFERENCE-INTEGRATION.md). That merged bundle is a separate synthetic reference; it is not a production integration, not an AIGov runtime integration and not an endorsement of CoreGuard.

## License and provenance

This reference package is part of CoreGuard. The AIGov bundle referenced above carries `AGPL-3.0-only` for its new code according to its own documentation; CoreGuard links to that bundle and does not copy its code into this repository.
