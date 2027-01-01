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
| SoftHSM2 / PKCS#11-shaped adapter | `softhsm-pkcs11-provider.mjs`, `softhsm-pkcs11-native-backend.mjs` | Same provider contract methods; PKCS#11-shaped backend port; in-process simulation backend; passes lifecycle tests. An opt-in native backend was also smoke-tested against a real **SoftHSM2 2.6.1 software token** through `pkcs11js` (20/20 checks) | **SIMULATION only.** Not a physical HSM. No native PKCS#11 binding is bundled or required by CI. SoftHSM2 is software, not hardware. See [SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md](../../docs/execution-trust/SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md) |
| OpenBao Transit adapter (optional production adapter) | `openbao-transit-provider.mjs` | Async same provider contract methods over a self-hosted OpenBao Transit HTTP API: Ed25519 sign/verify, aes256-gcm96 wrap/unwrap, rotation and revocation. 7 offline mock-HTTP tests pass; live dev-mode smoke against OpenBao 2.7.4 passed 18/18 checks | **Optional production adapter, not production-approved and not the default.** Requires a self-hosted OpenBao server; not an HSM. Process-local metadata; no TLS/policy/seal/unseal/HA/backup/audit-device validation. See [OPENBAO-TRANSIT-RUN-2027-01-01.md](../../docs/execution-trust/OPENBAO-TRANSIT-RUN-2027-01-01.md) |
| Provider conformance runner | `provider-conformance.mjs` | Shared lifecycle scenarios any provider can run: create, sign/verify, tamper, rotate, historical verify, wrap/unwrap, revoke, invalid input | In-process contract check only; not a certification or external audit |
| Sign-only service | `sign-only-service.mjs` | `signData` signs bytes through the provider and returns a signature record with key version and data digest; `verifySignature` fails closed on tamper, wrong version, revoked or unknown key | Local reference; not a hosted signing API, not an HSM, not production KMS |
| KMS reference demo | `kms-key-provider-demo.mjs` | Runs the conformance suite plus sign, verify, rotate, revoke and tamper checks for the local provider and the simulated PKCS#11 provider | Offline synthetic demo only |
| Envelope encryption | `envelope-encryption.mjs` | Per-message AES-256-GCM data key wrapped by the provider; context binding; tamper detection | Local reference; no key custody hardware |
| Signing service | `signing-service.mjs` | Canonical JSON, SHA-256 payload digest, Ed25519 receipts with `keyId`, `keyVersion`, algorithm and verification metadata; strict verifier; fail-closed clock and audit | Local signed-receipt shape; not AIGov runtime integration |
| Resilience | `resilience.mjs` | Region node, two-region gateway, replay fence over durable shards + anchor, stale-region detection, independent readback check | Simulated regions in local files; not consensus, not HA |
| Cross-process worker | `region-worker.mjs` | Opens the encrypted keystore in a separate OS process, verifies an authorization, claims replay, signs an execution receipt | Local process test harness only |
| Audit sink | `audit-log.mjs` | Append-only JSONL lifecycle/sign/wrap events without secret material; validates event and appends under one same-inode POSIX flock lock (directory fallback elsewhere) | Local evidence file; not a tamper-evident audit service |
| Offline demo | `demo.mjs` | Three-minute synthetic commercial story with 12 checks | Synthetic data only; no live funds, network or customer data |
| Offline verifier | `verify.mjs` | One command that runs the demo and all three offline test files in a clean temporary directory | Local reference check only; not a production audit |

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
| HSM / PKCS#11 | PKCS#11-shaped adapter with an in-process simulation backend; passes the provider lifecycle tests. An opt-in native binding (`pkcs11js`) ran the adapter lifecycle against a SoftHSM2 2.6.1 software token (Ed25519 sign/verify, AES-256-GCM wrap/unwrap, rotation, revocation, `CKR_ATTRIBUTE_SENSITIVE` on key export) | **No physical HSM.** SoftHSM2 is software simulation, not hardware; native binding is not bundled and that smoke run is opt-in, not in CI. No production custody, token recovery or hardware protection |
| Cloud KMS / OpenBao | Optional OpenBao Transit adapter (`openbao-transit-provider.mjs`) implements the provider contract asynchronously over a self-hosted OpenBao Transit API | **Optional production adapter, not production-approved.** OpenBao is not an HSM; live smoke used OpenBao 2.7.4 dev mode only. Not tested: TLS, ACL policies, seal/unseal, HA, backup/restore, audit device, token renewal, namespaces, multi-process metadata recovery. No cloud KMS adapter shipped here |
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
$ node --test test/integrations/key-management-openbao-transit-adapter.test.mjs
```

### Track 1: KMS key-provider reference

The first Enterprise Readiness track is a small, reproducible KMS key-provider reference. It contains:

- one provider contract (`provider-interface.mjs`);
- one software provider (`local-provider.mjs`) and one simulated PKCS#11-shaped provider (`softhsm-pkcs11-provider.mjs`);
- one shared lifecycle conformance suite (`provider-conformance.mjs`) that both providers pass;
- one sign-only service (`sign-only-service.mjs`) with fail-closed verification;
- an offline demo (`kms-key-provider-demo.mjs`) and tests (`test/integrations/kms-key-provider-reference.test.mjs`).

Run it offline:

```text
$ node examples/key-management-resilience/kms-key-provider-demo.mjs
$ node --test test/integrations/kms-key-provider-reference.test.mjs
```

### Optional native-binding run against a SoftHSM2 software token

The default tests above use only the in-process simulator. To exercise the same adapter against a real **SoftHSM2 software token** through the native `pkcs11js` binding, prepare a local SoftHSM2 token and a `pkcs11js` install outside the repo, then run the opt-in smoke script. This is still **software simulation, not a physical HSM**; the native binding and SoftHSM2 are not bundled and are not needed by CI.

```text
$ SOFTHSM2_MODULE=/path/to/libsofthsm2.so \
  SOFTHSM2_TOKEN_LABEL=coreguard-pkcs11-test \
  SOFTHSM2_PIN='<test-pin-not-for-production>' \
  PKCS11JS_PATH=/path/to/node_modules/pkcs11js \
  node examples/key-management-resilience/softhsm-pkcs11-native-smoke.mjs
```

Observed 2027-01-01 result, limits and non-claims: [SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md](../../docs/execution-trust/SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md).

### Optional OpenBao Transit adapter (self-hosted, optional production adapter)

`openbao-transit-provider.mjs` is an optional production adapter for a self-hosted OpenBao server with the Transit secrets engine. It is **not** the default provider and **not** production-approved; OpenBao is not an HSM. The offline tests use an in-process HTTP mock of the Transit API, so CI does not need OpenBao. A live smoke script is available for a configured OpenBao instance; it fails closed when the address or token is missing. The adapter's key metadata is process-local and its verification requires OpenBao.

```text
$ node --test test/integrations/key-management-openbao-transit-adapter.test.mjs
$ OPENBAO_ADDR=http://127.0.0.1:8200 \
  OPENBAO_TOKEN='<test-token-not-for-production>' \
  OPENBAO_TRANSIT_MOUNT=transit \
  node examples/key-management-resilience/openbao-transit-smoke.mjs
```

Observed 2027-01-01 result, limits and non-claims: [OPENBAO-TRANSIT-RUN-2027-01-01.md](../../docs/execution-trust/OPENBAO-TRANSIT-RUN-2027-01-01.md).

## Re-run and verify

For a one-command check from a clean checkout (Node 18 or newer; no `npm install`, external network, credentials or optional provider setup), run from any directory:

```text
$ node examples/key-management-resilience/verify.mjs
```

It runs the offline demo and all three offline test files in a fresh temporary directory, removes optional provider and secret environment variables from the child processes, cleans up the temporary directory, and prints a PASS/FAIL summary with a non-zero exit code on any failure.

All commands run offline from the repository root with Node built-ins; no network call, no paid service and no Go toolchain are needed for this package. You can also run each command directly:

```text
$ node examples/key-management-resilience/demo.mjs
$ node --test test/integrations/key-management-resilience.test.mjs
$ node --test test/integrations/key-management-softhsm-adapter.test.mjs
$ node --test test/integrations/key-management-openbao-transit-adapter.test.mjs
```

The demo prints 12 checks and ends with `Production approval: NOT_CLAIMED. Production status: HOLD.` The test files cover provider contract, lifecycle, rotation, revocation, non-exportability, encrypted persistence, wrong/tampered keystore, write failure, audit sink, envelope encryption, receipt metadata and tampering, non-ASCII signature regression, clock failure, payload binding, replay across restart and processes, duplicate across simulated regions, stale-region disagreement, state-store failure, readback missing/mismatch, cross-process worker behavior, the SoftHSM2 simulation adapter and the OpenBao Transit mock-HTTP adapter.

## Production gaps (honest)

See the dedicated page for the six production-readiness gaps and the work needed to close each one: [PRODUCTION-READINESS-GAPS.md](PRODUCTION-READINESS-GAPS.md) (HSM/KMS, real multi-region HA, SLA, monitoring, disaster recovery and independent audit).

| Gap | Status | What would close it |
|---|---|---|
| Production KMS/HSM | Not production-ready | Optional OpenBao Transit adapter exists, but production deployment work remains: real HSM or managed KMS, OpenBao production deployment (TLS, policies, seal/unseal, HA, backup, audit device), key ceremony, access controls and independent review |
| Production multi-region HA | Not proven | Two independently operated regions, replication/consensus, failover drills, monitoring and SLA |
| SoftHSM2 PKCS#11 adapter | Simulation adapter built and tested; opt-in native-binding smoke run against a real SoftHSM2 2.6.1 software token completed (20/20 checks, software simulation only) | Documented in [SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md](../../docs/execution-trust/SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md). Still not a physical HSM: no hardware custody, token recovery/reload, PIN lifecycle, multi-process testing or independent audit. Production status remains HOLD |
| OpenBao Transit adapter | Optional production adapter built; 7 offline mock-HTTP tests pass; live smoke against OpenBao 2.7.4 dev mode passed 18/18 checks | Documented in [OPENBAO-TRANSIT-RUN-2027-01-01.md](../../docs/execution-trust/OPENBAO-TRANSIT-RUN-2027-01-01.md). Still not production-approved and not an HSM. Next: real self-hosted OpenBao deployment with TLS, ACL policies, token renewal, seal/unseal, backup/restore, HA, audit-device delivery, multi-process metadata recovery, key ceremony and independent review |
| Independent security audit | Not performed | Third-party review of code, key custody and operational controls |
| Commercial traction | Not established | A paid pilot with agreed scope and acceptance criteria; this package is engineering evidence, not a customer or funding commitment |
| Enterprise operations | Open work | SLA, monitoring, incident response, backups, disaster recovery, contracts and support |

## Related public record

The earlier AIGov synthetic reference bundle was reviewed and merged in `AIGovDev/aigov-integrations#18`. CoreGuard records that review with explicit claim boundaries in [docs/execution-trust/AIGOV-REFERENCE-INTEGRATION.md](../../docs/execution-trust/AIGOV-REFERENCE-INTEGRATION.md). That merged bundle is a separate synthetic reference; it is not a production integration, not an AIGov runtime integration and not an endorsement of CoreGuard.

## License and provenance

This reference package is part of CoreGuard. The AIGov bundle referenced above carries `AGPL-3.0-only` for its new code according to its own documentation; CoreGuard links to that bundle and does not copy its code into this repository.
