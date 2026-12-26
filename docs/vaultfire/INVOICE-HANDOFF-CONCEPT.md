# Invoice-Preparation Handoff — Conceptual Verification Design (CoreGuard proposal)

**Status:** CoreGuard-side conceptual proposal (draft). **Not agreed. Not an integration. Not an implementation commitment.**  
**Context:** follows VF-CG-03 independent comparison (10/10 decision+reason agreement on the frozen synthetic fixture).  
**Boundary:** fictional/offline design only. No real customer data, funds, wallets, production credentials, or system access.

## 1) Purpose
Define a minimal, reusable trust pattern for a single fictional handoff: an invoice is prepared by one system and handed to another system, with an independent verification layer able to evaluate the evidence without trusting either system's final label.

## 2) Design principle (separate claims)
Do **not** collapse into one "approved" signal:
1. **Authority to prepare** — actor was authorized to request/prepare this invoice within declared scope.
2. **Integrity of prepared result** — prepared invoice matches approved intent (revision, recipient, amount, currency, operation, identifiers).
3. **Authority to hand off** — sufficient, current evidence permits this specific artifact to be handed to the next system.

**MATCH is not payment authorization, not settlement, not delivery.** `VERIFIED != SAFE`.

## 3) Roles
| Role | Responsibility | Must attest/provide |
|---|---|---|
| Requesting system | Original intent + requested operation | intent id, requested operation, actor/role, scope context |
| Preparation system | Produces draft/artifact | prepared invoice, revision, canonical artifact commitment, preparation attestation |
| Authority source | Authorization/status evidence | authority record, scope, validity window, status/revocation, provenance, freshness |
| Independent verification layer (CoreGuard) | Checks bindings + evidence | deterministic decision + reason + verifiable receipt (review input only) |
| Receiving/reviewing system | Makes its own acceptance decision | acknowledgment (if handoff performed), own policy |

## 4) Minimal evidence envelope (proposed)
- `requestId`, `invoiceId`, `revision` (unique, replay-safe identifiers)
- original authorized intent + permitted operation
- requesting/preparing actor identity + declared role
- authority record: scope, validity window, status, provenance, statusSequence/observedAt
- canonical invoice representation or commitment (hash) + field binding
- binding evidence: prepared artifact ↔ approved intent
- trusted evaluation context (`evaluationTime`) + freshness policy
- handoff id + idempotency/replay key
- receiving-system acknowledgment (only if handoff performed)

Privacy note: a digest proves integrity/commitment, **not** confidentiality. The design must define public vs private fields and minimum disclosure for verification.

## 5) Reviewer checks (fail-closed)
- authority/scope consistency
- request-to-invoice field binding (recipient/amount/currency/revision/operation)
- evidence authenticity/provenance
- expiry/revocation/freshness (incl. clock-skew policy)
- replay/duplicate-handoff conditions
- missing/malformed/contradictory/unverifiable evidence => **HOLD/UNVERIFIABLE** (never silent PASS)

Decision vocabulary (conservative): `MATCH | HOLD | MISMATCH | UNVERIFIABLE`.

## 6) Threat/ambiguity cases (minimum)
- stale authority / revoked authority / wrong-sequence or rollback
- prepared invoice field drift (recipient/amount/currency/revision)
- replayed handoff / duplicate acknowledgment
- malformed/corrupted manifest or evidence
- unknown source / unverifiable provenance
- over-claim: MATCH interpreted as payment/delivery authority

## 7) Boundary question (must align before design is settled)
When "invoice-preparation handoff" is used, is the critical boundary:
- (A) preparation system hands a completed invoice to another system for **review**, or
- (B) receiving system accepts the invoice as an **authorized next action**?

This determines required attestations and what the independent reviewer may conclude.

## 8) Non-goals / limits
- No Vaultfire integration, no adapter, no production deployment.
- No real data/funds/credentials. No live authority source.
- No publication of joint results and no commercial commitment without separate written agreement.
- Each party retains existing IP.

## 9) Next step (if Vaultfire confirms boundary)
Produce a 1-page evidence schema + sequence diagram + reviewer checklist + threat table for the chosen boundary (A or B), still fictional/offline, then decide whether a narrowly scoped funded technical evaluation is warranted.
