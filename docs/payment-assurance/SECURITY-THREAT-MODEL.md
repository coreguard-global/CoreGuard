# Payment Assurance — Security & Threat Model (Reference)

**Status:** reference / design-hardening document.  
**Scope:** `packages/payment-assurance/*` reference implementation (synthetic/offline).  
**Not a claim:** not an independent security audit, not a penetration test, not production certification, not a custody/signing/settlement guarantee. `VERIFIED != SAFE`.

## 1. Assets (what must be protected)
- Decision integrity (ALLOW/DENY/HOLD and reason) — must not be forgeable or silently altered.
- Evidence integrity/authenticity — evidence must not be accepted when tampered or untrusted.
- Authorization binding — decision must bind to exact intent (amount/asset/payee/purpose).
- Replay/idempotency state — no double execution on replay/conflict/corrupt store.
- Temporal correctness — stale/expired/future-skewed evidence must not authorize action.
- Trust anchors — keys/registry must be explicit, scoped, and revocable.
- Auditability — decisions must be explainable and independently verifiable.

## 2. Trust boundaries
| Boundary | Trusted (reference assumption) | Untrusted / fail-closed |
|---|---|---|
| Evidence payload | Only after schema + provenance + authenticity + freshness checks | Missing/unknown/conflicting/tampered evidence |
| Trust registry | Pinned registry / operator-configured keys with status+validity+purpose | Unknown/expired/revoked/wrong-purpose key |
| Clock | Explicit `evaluationTime`/`now` within skew policy | Missing time, skew-exceeded, future evidence |
| Replay store | Atomic, readable, lockable store | Corrupt/unreadable/lock-timeout store |
| Verifier | Independent recomputation from bytes/inputs | SDK self-report without verifiable receipt/digest |
| Network/rails | **Out of scope** (no live rail) | Any live rail claim without authoritative signed evidence |

## 3. Threats and controls (STRIDE-style, practical)

| Threat | Example | Control (implemented/reference) | Status |
|---|---|---|---|
| Spoofing (evidence source) | Fake "settled" status/evidence | Evidence contract + provenance check; Ed25519 signature + trust registry (status/validity/purpose); manifest pin | Implemented (reference) |
| Tampering (receipt/evidence/manifest) | Modified decision or payload | Canonical digest + SHA-256; signed receipt verification; manifest hash verification; tamper fails verification | Implemented |
| Repudiation / unverifiable claim | "We decided ALLOW" with no proof | Signed decision receipt + independent JS/Python verifiers + decision log | Implemented (reference) |
| Information disclosure | Secrets/keys in logs | No private keys in receipts; keyId/public key only; decision log stores reason/ids (operator must avoid PII) | Partial (reference guidance) |
| Denial of service | Lock abuse / corrupt store / replay flood | Lock timeout fail-closed; corrupt-store fail-closed (`executionAllowed=false`); dedupe by idempotency key | Implemented (single-host reference) |
| Elevation / unsafe execution | Unknown outcome triggers retry | Fail-closed decision model; `executionAllowed` only FIRST_SEEN; binding/freshness/expiry gates; lifecycle state machine blocks illegal transitions | Implemented (reference) |
| Replay attack | Reuse same idempotency key with different payload | Decision-digest binding + conflict => HOLD/no-exec; CAS/versioned store detects conflict | Implemented |
| Time skew / stale evidence | Old evidence used after expiry | Temporal consistency policy (skew, observedAt<=now+skew, max age, expiry boundary >=validUntil fails) | Implemented (reference) |
| Rail semantic confusion | "authorized" treated as "settled" | Outcome classes + lifecycle state machine + explicit reason codes; settlement coverage declared, not assumed | Implemented (reference) |
| Distributed double-spend window | Two workers execute before sync | CAS/versioned replay guard reference; **NOT** a distributed consensus/HA lock | Reference only / NOT production HA |

## 4. Fail-closed invariants (must hold)
- Unknown/ambiguous/conflicting/missing evidence => **HOLD / no execution**.
- Manifest pin mismatch or missing required pin => **HOLD**.
- Trust key unknown/expired/revoked/wrong-purpose/invalid signature => **reject**.
- `evaluationTime >= validUntil` (expiry boundary) => **invalid/expired**.
- Replay same key + same digest => no execution. Same key + different digest => conflict/no execution.
- Corrupt/unreadable/lock-timeout replay store => no execution.
- `VERIFIED` means checks passed for declared evidence; it **does not** mean safe to settle/pay.

## 5. Known limits / residual risks
- No live Base/Stripe connector or authoritative rail adapter (NOT_BUILT).
- No real key custody/HSM/KMS production integration (reference interface only).
- No distributed consensus/HA idempotency service (file CAS reference only).
- No external independent security audit / pen test.
- No production SLA/monitoring/alerting stack (reference observability only).
- Rail-specific settlement finality/reorg/chargeback semantics require real evidence contracts per workflow.

## 6. Evidence / tests
- `test/integrations/payment-assurance-evidence-contract.test.mjs` (contract, provenance, temporal, replay CAS, lifecycle, verification, observability, binding)
- `test/integrations/payment-assurance-phase7-*.test.mjs` (replay/signing)
- `test/integrations/payment-assurance-phase6.test.mjs`, `test/integrations/payment-assurance-sdk.test.mjs`
- `examples/x402-payment-assurance/` + `examples/x402-0xcon-compat-demo/` (synthetic reproducible packs)

## 7. Pre-production checklist (blocking)
- [ ] Independent security audit + threat review on real deployment.
- [ ] Real trust anchor / key custody / rotation / revocation operations.
- [ ] Rail-specific authoritative evidence adapters (Base/Stripe/etc.) with signed provenance.
- [ ] Distributed idempotency store with HA semantics and tested failure modes.
- [ ] Time source policy (NTP/attested time) and skew/freshness SLOs.
- [ ] Monitoring/alerts for HOLD spikes, conflicts, store errors, verify failures.
- [ ] Written PoC scope + acceptance criteria + legal/commercial terms.
