# CoreGuard ? 0XCON ? Phase 7 Compatibility Mapping (Technical, Evidence-First)

**Status:** proposed technical review document (draft for review).  
**Prepared by:** CoreGuard (Eslam).  
**Date:** 2026-12-25.  
**Scope:** published materials and synthetic evidence only. No access to 0XCON/BeyondGlobal systems. No implementation. No production integration. No independent security assessment claim.

> **Boundary (explicit):** This is an architectural compatibility mapping, not an adoption decision, not an integration, not a security audit, and not a production-readiness claim. `VERIFIED != SAFE`. `UNKNOWN` / ambiguous / conflicting / missing evidence => **HOLD** (fail-closed).

## 1. Evidence basis (published / reproducible)

| Evidence | Reference |
|---|---|
| Phase 7 reference release | `payment-assurance-v0.3.0-ref` (target commit `7baa77e84acaf8fa0054d0174be8f4471cd9e0ca`) ? https://github.com/coreguard-global/CoreGuard/releases/tag/payment-assurance-v0.3.0-ref |
| Phase 7.1 replay hardening | PR #255 / `c1bba83a` (replay store fail-closed on corruption, atomic save+fsync, lock, execution gate) |
| Phase 7.2 signed evidence/receipts + trust registry + independent verifier | PR #256 / `3d97af8b` (Ed25519 signed receipts/evidence verification, trust registry reference, independent JS/Python verifiers) |
| Phase 7.3 0XCON-compat adapter demo + PoC acceptance criteria | PR #257 / `c355ad80` (synthetic adapter demo + PoC acceptance criteria) |
| Fixes (BOM / CI / snapshot) | PR #258/#259/#260 (no logic weakening; packaging/CI hygiene) |
| Reference implementation | `packages/payment-assurance/` (SDK + CLI + `verify-receipt.mjs` + `verify-receipt.py`) |
| Synthetic decision pack | `examples/x402-payment-assurance/` (14-case pack, manifest-pinned, independently verifiable) |
| Synthetic 0XCON-compat adapter demo (name only; not an integration) | `examples/x402-0xcon-compat-demo/` |
| Integration kit / PoC template | `docs/payment-assurance/INTEGRATION-KIT.md`, `docs/payment-assurance/POC-PROPOSAL.md` |
| CI signal (as reviewed by Matthew) | 8 GitHub Actions workflows green on the referenced commit (review noted in correspondence). |

Repro (published, synthetic): `node examples/x402-payment-assurance/verify.mjs` and `node examples/x402-0xcon-compat-demo/run-demo.mjs`.

## 2. What CoreGuard is (and is not) in this context

**Is (reference):** a fail-closed decision/evidence layer that evaluates retry/re-sign/release decisions from structured inputs and emits verifiable decision receipts. It separates *decision* from *execution*.

**Is not:** a payment rail, custodian, signer, wallet, settlement engine, fund mover, production gateway, KMS, or security-audited production service. It does not prove real-world settlement by itself; it evaluates the evidence it is given.

## 3. Compatibility mapping (5 areas requested + 5 open questions raised)

Status legend: **VERIFIED** = demonstrated in published synthetic/reference artifact; **NOT_VERIFIED** = not proven with real 0XCON data/rails; **NOT_BUILT** = not implemented; **BLOCKED** = requires 0XCON-side input/system access/authority decision.

| # | Area | CoreGuard reference evidence (published) | What is demonstrated | What is NOT proven / still required (0XCON-side or joint) | Status |
|---|---|---|---|---|---|
| 1 | Authoritative settlement evidence | 14-case pack (`examples/x402-payment-assurance/`): `settlement-status` is treated as NOT money-side authoritative by itself; settlement-confirmed cases require money-side evidence; verifier computes decision from inputs. | Model distinguishes *status claim* vs *money-side evidence*; "status failed but settled-confirmed" => `DENY` (ghost failure). "No money-side landed proof" => `HOLD`. | Which 0XCON/Base/Stripe source is the authoritative settlement/money-side record; how it is observed, signed, and delivered; finality/confirmation rules per rail. | VERIFIED (synthetic model) / BLOCKED (real authoritative source) |
| 2 | Evidence freshness & coverage | Freshness/coverage rules in verifier: expired coverage / coverage insufficient / missing freshness => fail-closed; boundary case: `evaluationTime >= validUntil` is invalid (expired). Manifest pin required for pack integrity. | Freshness is a first-class input; stale/missing/expired evidence does not authorize retry; decision is bound to evaluation context. | Real freshness windows per rail (Base block/finality, Stripe event time); clock source/trust; what "coverage" means for each 0XCON workflow. | VERIFIED (synthetic rules) / BLOCKED (real freshness contract) |
| 3 | Authorization-to-payment-intent binding | Binding checks: amount/payee/asset/intent/authorization/valid-until; mismatches fail closed. "Fresh authorization required" path requires a new authorization bound to the same intent and a new idempotency key. | Prevents amount/payee/intent drift on retry/re-sign; binds decision to authorization + validity; no-amount-change/no-intent-drift guard. | 0XCON's real authorization object shape, signing authority, expiry semantics, and which fields are canonical for "same intent". | VERIFIED (synthetic) / NOT_VERIFIED (real schema mapping) |
| 4 | Replay behavior across failures | `createPersistentReplayGuard` (atomic write+fsync+rename, lockfile, fail-closed on corrupt/unreadable store, `executionAllowed` only for FIRST_SEEN). Replay test covers corruption + concurrent workers. | Same key + same decision digest => replay (no second execution). Same key + different digest => conflict HOLD. Corrupt store => HOLD/STORE_ERROR, `executionAllowed=false`. | Distributed/idempotency semantics across 0XCON workers/regions; durable store choice; crash windows in real infra; interaction with Stripe idempotency/Base nonce. | VERIFIED (single-host reference) / NOT_VERIFIED (distributed prod semantics) |
| 5 | Compatibility with supported payment workflows | Synthetic 0XCON-compat adapter demo maps: unknown outcome, not-landed+fresh-auth+new-evidence, settled-confirmed/ghost failure. No rail-specific connector. | Mapping *shape* exists (inputs -> decision). Demonstrates how 0XCON-like cases become HOLD / ALLOW_RETRY_WITH_FRESH_AUTHORIZATION (policy input only) / DENY. | Real 0XCON workflow field mapping, state machine, retry triggers, and per-rail evidence objects. | VERIFIED (synthetic adapter shape) / NOT_VERIFIED (real workflows) |
| 6 | Evidence authenticity (raised by Matthew) | Ed25519-signed receipts/evidence verification; trust registry reference (status/validity/purpose, fail-closed); manifest SHA-256 pin verified at runtime; independent verifiers: `verify-receipt.mjs` (no SDK import) and `verify-receipt.py` (digest/id stdlib; signed receipts fail closed because stdlib Python cannot verify Ed25519). | A receipt/evidence object can be cryptographically verified against a pinned trust registry and manifest. Untrusted/invalid/expired/wrong-purpose key => fail-closed. | Real trust anchors (who signs money-side evidence), key custody/rotation/revocation source of truth, attestation chain, and whether 0XCON/Base/Stripe evidence can be signed/anchored to that trust model. | VERIFIED (crypto/reference) / BLOCKED (real trust anchors & custody) |
| 7 | Temporal consistency (raised by Matthew) | Evaluation context is explicit (`evaluationTime`); expiry boundary fail-closed (`>= validUntil` invalid); stale coverage handled; receipts bind decision inputs/digest. | Decisions are deterministic given explicit time/context; stale/expired context is not treated as fresh approval. | Trusted time source, monotonicity/clock-skew policy, ordering guarantees across systems, and how "observedAt"/block time/Stripe event time are normalized. | VERIFIED (synthetic deterministic context) / NOT_VERIFIED (real time authority) |
| 8 | Settlement coverage (raised by Matthew) | Cases cover: pending/unknown, not-landed, settled-confirmed, status/evidence conflict, fresh-auth retry path. Each yields explicit reason code. | Coverage exists for selected synthetic ambiguity classes; no silent allow on unknown. | Exhaustive 0XCON case list per workflow/rail; definition of "covered" per rail; which states are terminal vs retryable; handling of partial settlement/refunds/chargebacks/reversals. | VERIFIED (limited synthetic set) / BLOCKED (real coverage matrix) |
| 9 | Base payment workflow compatibility (raised by Matthew) | No Base connector. Only generic evidence fields in reference model. | Architectural slot exists for money-side evidence + binding + replay guard. | Base-specific authoritative evidence (tx hash, block, confirmations/finality, token/amount/payee, reorg handling), RPC/source trust, mapping to 0XCON workflow states. | NOT_BUILT / NOT_VERIFIED |
| 10 | Stripe payment workflow compatibility (raised by Matthew) | No Stripe connector. Only generic evidence fields in reference model. | Architectural slot exists for money-side evidence + binding + replay guard. | Stripe-specific authoritative evidence (PaymentIntent/Charge/BalanceTx IDs, event types, idempotency keys, webhook authenticity, settlement/payout timing), mapping to 0XCON workflow states. | NOT_BUILT / NOT_VERIFIED |

## 4. Per-axis detail (concise)

### 4.1 Authoritative settlement evidence
- **Demonstrated:** CoreGuard treats "payment status" as insufficient when money-side confirmation is missing/conflicting. Synthetic cases show HOLD on unknown/not-landed and DENY on status-vs-settlement conflict (ghost failure).
- **Control point:** `money-side evidence` must be an explicit evidence class, not inferred from a UI/status string.
- **Needed for PoC:** signed/attested source-of-truth per rail (what object proves "landed/not landed/unknown"? who signs/attests it?).

### 4.2 Evidence freshness & coverage
- **Demonstrated:** expiry boundary is fail-closed; stale/missing coverage blocks "fresh authorization" retry path.
- **Control point:** `evaluationTime` and evidence observation times are compared deterministically; no "best effort" allow.
- **Needed for PoC:** freshness SLOs and authoritative timestamps per rail/workflow.

### 4.3 Authorization-to-payment-intent binding
- **Demonstrated:** amount/payee/asset/intent/authorization binding; new idempotency key + fresh auth required for retry path; drift => deny/hold.
- **Control point:** decision binds to exact intent, not to a loose payment attempt.
- **Needed for PoC:** canonical 0XCON intent schema and which fields are immutable across retry.

### 4.4 Replay behavior across failures
- **Demonstrated:** persistent replay guard with lock + atomic fsync save + corrupt-store fail-closed + explicit `executionAllowed`.
- **Control point:** execution is a separate gate: only FIRST_SEEN returns `executionAllowed=true`; replay/conflict/store error do not.
- **Needed for PoC:** distributed replay/idempotency model (multi-worker), storage durability, timeout/recovery semantics.

### 4.5 Workflow compatibility (0XCON)
- **Demonstrated:** synthetic adapter maps representative cases (unknown, fresh-auth retry, settled-confirmed conflict). This is a **mapping demo**, not a connector.
- **Needed for PoC:** real workflow inventory (states, transitions, failure modes, retry triggers) and field-level mapping table.

### 4.6 Evidence authenticity
- **Demonstrated:** Ed25519 signatures over canonical digests; trust registry enforces status/validity window/purpose; manifest pin; independent verification scripts.
- **Important limit:** cryptographic verification proves integrity/authenticity *relative to trusted keys*; it does not make the upstream business fact true.
- **Needed for PoC:** trust anchor governance (who can sign what), key rotation/revocation, and real evidence signing/attestation path.

### 4.7 Temporal consistency
- **Demonstrated:** fixed evaluation context for deterministic verification; expiry boundary fail-closed.
- **Needed for PoC:** trusted clock / event-time policy; skew tolerance; precedence rules when timestamps conflict.

### 4.8 Settlement coverage
- **Demonstrated:** selected synthetic cases (14-case pack + 0XCON-compat demo scenarios).
- **Not proven:** full real-world coverage (partials, reversals, refunds, disputes/chargebacks, reorgs, delayed settlement).
- **Needed for PoC:** agreed case matrix per rail/workflow with expected decision per case.

### 4.9 Base / 4.10 Stripe compatibility
- **Demonstrated:** none (no live connectors, no rail-specific evidence adapters).
- **Architectural fit (only):** the model accepts structured evidence classes; a rail adapter would need to produce authoritative, freshness-bounded, authenticity-verifiable evidence mapped to the same decision contract.
- **Needed for PoC (minimum, per rail):**
  - **Base:** authoritative tx/receipt source; confirmation/finality policy; reorg handling; token/amount/recipient binding; RPC trust model; failure/unknown states.
  - **Stripe:** authoritative object/event source (PaymentIntent/Charge/etc.); webhook signature/authenticity; idempotency semantics; settled vs authorized vs failed vs disputed states; payout/funds-availability distinction.

## 5. Minimum evidence contract for a real PoC (proposed)

For any rail/workflow case to be decisionable (not HOLD), the input should provide:

| Field class | Minimum requirement | Fail-closed default |
|---|---|---|
| Intent identity | stable intent id + amount + asset + payee/recipient + purpose/context | missing/mismatch => HOLD/DENY (by rule) |
| Authorization | auth id/scope, bound to intent, valid-until, issuer | missing/expired/unbound => DENY/HOLD |
| Money-side evidence | authoritative evidence object (rail-specific) with observation time/source | missing/unknown => HOLD |
| Freshness | evidence observed-at / coverage window / evaluationTime | stale/expired/unclear => HOLD |
| Authenticity | signature/attestation verifiable against trusted key/registry (or explicit "unverified" label) | unverifiable when required => HOLD |
| Idempotency/replay | idempotency key + decision digest binding | conflict/corrupt store => HOLD, no execution |
| Outcome class | landed / not-landed / unknown / conflict (explicit) | ambiguous/conflict => HOLD |

## 6. Risks / unknowns (honest)

- **No real rail proof:** Base/Stripe compatibility is NOT_PROVEN.
- **Trust anchor gap:** crypto verification is only as strong as key governance and source authenticity.
- **Time authority gap:** real systems need trusted clocks and ordering rules.
- **Distributed replay gap:** reference is single-host; multi-worker/region semantics need design.
- **Coverage gap:** synthetic set is small; real workflows include partials/reversals/disputes/reorgs.
- **No security audit:** reference code is not an independent security audit.

## 7. Proposed low-risk next step (if Matthew finds value)

A **narrow, funded, written PoC** (separate approval) with:
1. One workflow + one rail first (Base *or* Stripe), synthetic/redacted evidence only.
2. A field-level mapping table (0XCON -> CoreGuard evidence contract).
3. Pre-agreed case matrix + pass/fail criteria (including fail-closed on unknown/conflict).
4. Deliverables: mapping, reproducible run, receipts/verifier output, gap report.
5. Explicit terms: scope, responsibilities, acceptance criteria, IP, commercial, no production integration/SLA/custody/settlement guarantee.

## 8. Conclusion (evidence-first)

CoreGuard Phase 7 demonstrates a **reference, fail-closed** decision model for retry/re-sign under ambiguity: explicit evidence binding, freshness/expiry controls, replay/conflict blocking, signed receipts, manifest pinning, and independent verification (JS/Python).  
What remains open for 0XCON is not the principle, but the **real evidence contract**: authoritative rail evidence sources, authenticity/trust anchors, temporal consistency rules, and Base/Stripe workflow mapping. These are precisely the right PoC questions.
