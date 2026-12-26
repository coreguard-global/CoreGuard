# 0XCON Contract Snapshot ($99) — Stripe PoC Scope (Draft)

**Status:** draft proposal (reference). No live integration. No production claim.

## 1) Objective
Validate, with measurable evidence, whether CoreGuard can provide fail-closed payment/execution assurance for the **0XCON Contract Snapshot ($99 USD)** workflow on **one rail: Stripe**.

Core question: *May the system issue/deliver a Contract Snapshot when payment evidence is missing, stale, conflicting, ambiguous, or mismatched?*

## 2) Scope (single workflow, single rail)
- Workflow: 0XCON Contract Snapshot purchase ($99 USD) -> delivery/issuance decision.
- Rail: Stripe (single rail). **Phase A uses Stripe Sandbox + synthetic/redacted evidence only** (no live charges, no production keys, no transaction fees).
- Integration shape: reference adapter/verification layer (decision + receipt), not a payment processor replacement.

## 3) In-scope case matrix (acceptance targets)
| Case | Expected |
|---|---|
| Confirmed payment, amount/payee/intent match, not delivered yet | ALLOW once (reference decision; not fund movement) |
| Duplicate webhook event (same event redelivered) | DENY no-redelivery (event dedupe; no double processing) |
| Settled/confirmed but delivery already issued | DENY duplicate delivery (delivery dedupe; separate from webhook dedupe) |
| Missing/delayed webhook / unknown outcome | HOLD |
| Interrupted processing / ambiguous/conflicting state | HOLD |
| Stale/expired evidence or expired authorization | HOLD |
| Amount/payee/intent mismatch (evidence vs request) | HOLD (fail-closed: HOLD_EVIDENCE_INTENT_MISMATCH) |
| Evidence intentId mismatch | HOLD (fail-closed: HOLD_EVIDENCE_INTENT_MISMATCH) |
| Unsigned evidence | HOLD (evidence authenticity required) |
| Tampered evidence signature | HOLD (evidence authenticity required) |
| Settled but delivery NOT issued | ALLOW once (settlement != delivery) |
| Unjustified retry (no fresh auth / no new evidence) | HOLD/DENY (fail-closed) |
| Already settled / no second charge | DENY |
| Duplicate evidence collection (same evidenceId, new event) | DENY (DENY_DUPLICATE_EVIDENCE_NO_RECOLLECTION) |
| Persistent identity after simulated restart (delivery key already recorded) | DENY (DENY_DUPLICATE_DELIVERY) |

Gap closures implemented in the reference (P0 of the review): evidence/request intent binding (evidence intentId/amount/asset/payee must match the request), required evidence signature verification against a trust registry (unsigned/tampered evidence fails closed), file-backed versioned replay stores (`createVersionedReplayGuard`) so operation identity survives a simulated restart, duplicate evidence collection prevention, and an independent receipt verifier (`verify-poc.mjs`) that re-derives receipts from `result.json` alone.

## 4) Deliverables
1. Written case matrix + evidence schema mapping (Stripe evidence -> CoreGuard contract).
2. Reference adapter + deterministic verifier run (sandbox/synthetic).
3. Signed decision receipts (Ed25519) + independent verification output.
4. Idempotency/replay evidence (duplicate/conflict/no-double-exec).
5. Final report: results, limits, residual risks, production-readiness gaps.

## 5) Acceptance criteria
- Same inputs => same decision + reason + receipt digest (deterministic).
- Unknown/ambiguous/conflicting/missing/stale evidence => **HOLD** (fail-closed).
- No double delivery / no unjustified retry / no second charge decision on settled evidence.
- Binding enforced (amount/asset/payee/intent/authorization).
- Every decision has reason code + verifiable receipt.
- No live funds moved; no production credentials used.
- CoreGuard receipt signatures verified; **Stripe raw webhook signature verification** is a funded sandbox-integration step (not claimed by this offline reference).
- Webhook duplicate decision != HTTP ACK policy: in production, deduped events must not be reprocessed but the endpoint should ACK appropriately per Stripe retry semantics (integration-scope).

## 6) Responsibilities (proposed)
- **BeyondGlobal/0XCON:** workflow owner; provide sandbox/test evidence shape or redacted samples; confirm acceptance criteria; designate reviewer.
- **CoreGuard:** implement reference adapter/verification, run case matrix, produce receipts/report, document limits.
- **Joint:** agree scope, timeline, pass/fail, and go/no-go for next phase.

## 7) Timeline / milestones (example, adjustable)
- M1 (Week 1): scope + case matrix + evidence mapping signed off.
- M2 (Week 2): reference adapter + sandbox/synthetic run + receipts.
- M3 (Week 3): report + review + go/no-go.

## 8) Commercial / legal (to agree in writing before implementation)
- **Funding:** BeyondGlobal-sponsored funded PoC (fixed fee / milestone-based). No free open-ended implementation.
- **IP:** each party retains background IP. CoreGuard retains verification engine/protocols/SDKs. 0XCON/NEXUS retain their background IP. Project-specific deliverables/license terms agreed in writing before start.
- **No exclusivity / no transfer** of CoreGuard ownership by default.
- **Confidentiality / data handling:** synthetic or redacted evidence only in Phase A; no production credentials.
- **Next step after success:** commercial license/API (usage/volume) and/or joint offering; NEXUS agent-payment assurance as separate scoped track.

## 9) Explicit boundaries
- Reference/offline/sandbox PoC only. Not a live Stripe integration. Not production certification.
- `VERIFIED != SAFE`. `MATCH/ALLOW` in reference = policy decision on verified evidence, not fund movement / settlement / delivery guarantee.
- No custody, no signing keys for real funds, no KMS/HSM production claims, no external security audit claim.

## 10) Go/No-Go
Proceed only after written agreement on scope, budget, milestones, acceptance criteria, IP, and responsibilities.
