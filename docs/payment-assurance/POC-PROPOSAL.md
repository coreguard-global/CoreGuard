# CoreGuard Payment Assurance ? Narrow PoC Proposal (template)

**Status:** proposal template (no commitment). To be agreed in writing before any PoC.

- Commercial/buyer validation (reference): [BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md](./BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md)

## 1. Objective
Validate whether CoreGuard's retry/re-sign decision model maps to a real 0XCON/BeyondGlobal payment retry case and reduces unsafe/ambiguous retry decisions.

## 2. Scope (narrow)
- Offline/recorded evidence only (no production control, no custody, no signing).
- One retry/re-sign flow, limited case set agreed in advance.
- Inputs provided/approved by partner; no customer data required beyond synthetic or redacted records.

## 3. Deliverables
- Compatibility mapping (partner case -> CoreGuard input schema)
- Reproducible run (commands + manifest hashes + receipts)
- Pass/fail report against pre-agreed acceptance criteria
- Gap list (what is not proven / not supported)

## 4. Acceptance criteria (example)
- All agreed cases produce deterministic decisions.
- Unknown/ambiguous/conflicting evidence => HOLD (no unsafe allow).
- No amount/payee/intent drift on retry.
- Expiry/duplicate/replay guards behave as specified.
- Every decision has a receipt digest and reason code.

## 5. Responsibilities
- CoreGuard: provide pack/verifier/adapter, run evaluation, document limits.
- Partner: provide scenario definition and allowed evidence fields (or synthetic equivalent), review results.

## 6. Commercial / legal (to be agreed separately)
- Written scope + acceptance criteria + timeline + price before start.
- No IP assignment by default; no open-ended support.
- No production integration, no SLA, no custody, no settlement guarantee.

## 7. Success signal for next phase
If results match and gaps are acceptable: define paid pilot / integration scope (separate agreement).
