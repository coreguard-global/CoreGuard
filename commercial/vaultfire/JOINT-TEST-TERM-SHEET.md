# VF-CG-02 joint test - non-binding collaboration term sheet (draft)

**Status:** draft for discussion. Non-binding. Not signed. No exchange with
Vaultfire has occurred. This is not a partnership, investment, purchase order
or funding commitment.

**Date:** 2026-12-23.

## 1. Parties and purpose

- **CoreGuard** - open verification infrastructure project; contributes the
  approval-to-execution binding layer and the VF-CG-02 fixture.
- **Vaultfire** - potential collaborator; invited to review the shared record
  format, define its verification requirements, and run its own verifier on one
  public synthetic sample.

Purpose: run **one bounded synthetic joint test** to check whether both sides
can verify the same approval-to-execution equality evidence without sharing
secrets or real data, and to document what worked, what failed and what
integration would be useful.

## 2. Scope (one synthetic test only)

- One synthetic hidden invoice, one approver principal, one executor principal,
  one approval and one execution bound to the same hidden invoice digest.
- Offline: no network, no funds, no wallets, no real customer data, no
  production keys.
- CoreGuard provides:
  - the VF-CG-02 generator, public artifact and public trust anchor;
  - two independent verifiers (Python stdlib and Node/OpenSSL);
  - the shared record format and joint test protocol;
  - verification of authority scope, statement binding and the equality proof;
  - the execution gate: `HOLD` when proof is missing, failed, `UNKNOWN` or the
    approval id was already used in the local set.
- Vaultfire provides:
  - its view of the approval/consent and log format;
  - its verification requirements and any additional acceptance conditions;
  - its own verification run against the same public sample;
  - written technical feedback.
- Shared outputs:
  - a short joint report;
  - re-verifiable results (artifact hash, anchor hash, outcomes, control
    results);
  - a list of integration opportunities and open gaps.

Anything beyond this single synthetic test is out of scope unless separately
agreed in writing.

## 3. No secret exchange and data handling

- Only public artifacts are shared: commitments, proof, signed statements,
  grants, public trust anchor and result summaries.
- Never shared: private keys, hidden invoice fields, invoice digest, blindings,
  proof nonces, real customer data, production credentials.
- Each side keeps its own files in its own environment.
- Results may be published only as the joint report states; each side may
  correct or annotate its own statements.

## 4. Intellectual property and no free-development clause

- Each party retains all pre-existing intellectual property, code, marks and
  data. No assignment or license is granted except the limited right to read
  and verify the shared public sample for this test.
- CoreGuard's published repository materials remain under their existing
  license; no exclusive license, option, joint ownership or escrow is created.
- Neither party is obligated to develop features, integrate systems, provide
  support or give more free engineering time beyond this single test.
- Any further work, SDK/API integration or paid evaluation requires a separate
  written agreement and, if applicable, an order form with price and payment
  terms.

## 5. Costs, timeline and termination

- Each party bears its own costs for the synthetic test. No fee is payable
  under this term sheet.
- Proposed timing after both sides confirm in writing: format review, then one
  sample run and result comparison, then a short report (target two to four
  weeks in total). Dates are targets, not promises.
- Either party may stop the test at any time by written notice. Pre-existing IP
  and confidentiality obligations survive.

## 6. After the test: separate commercial discussion

The joint test does not commit either party to buy, sell, partner, invest or
refer. After the joint report exists, the parties may separately discuss:

1. whether Vaultfire has a real need for an approval-to-execution verification
   layer;
2. a paid evaluation or bounded PoC for Vaultfire or a client of Vaultfire;
3. an SDK/API integration if an actual integration need appears;
4. introducing CoreGuard to companies in Vaultfire's network;
5. a strategic partnership or investment discussion with separate terms,
   diligence and counsel.

No equity, valuation, revenue share or funding amount is promised or implied by
this term sheet.

## 7. Non-binding acknowledgement

This term sheet is a statement of intent for discussion only. It creates no
legal obligation other than good-faith discussion, and no binding agreement
exists until both parties sign a separate written agreement.

| Party | Name / role | Signature | Date |
|---|---|---|---|
| CoreGuard | | | |
| Vaultfire | | | |
