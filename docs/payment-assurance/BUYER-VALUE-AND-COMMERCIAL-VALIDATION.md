# Buyer Value & Commercial Validation Framework (Payment Assurance)

**Status:** buyer-facing commercial framework (draft, evidence-bounded).  
**Scope:** CoreGuard Payment Assurance reference capability as published in this repository.  
**Not a claim of:** production readiness, live rail integration, certification, customer adoption, revenue, or partner endorsement.

> **Boundary (explicit):** This document describes a commercial validation path for a reference capability. It does not authorize production use, real-money movement, or live Stripe/Base integration. `VERIFIED != SAFE`. Missing/ambiguous/conflicting/stale evidence must fail closed (`HOLD`/deny-by-policy) unless a written pilot design says otherwise.

## A. Executive proposition

### The problem
Payment infrastructure can often tell a system that a payment attempt was created, authorized, captured, or reported as settled. For consequential actions (deliver a digital product, issue a contract snapshot, unlock an agent action, ship a service, or trigger a retry), **payment status alone may be insufficient evidence**.

Common failure modes:
- **Duplicate processing:** the same event is seen twice (webhook redelivery, replay, retry) and triggers duplicate fulfillment or duplicate operator action.
- **Ambiguous outcome:** the system cannot prove whether money moved, evidence is stale, or sources conflict.
- **Stale evidence:** an old or expired authorization/evidence object is used after its validity window.
- **Interrupted operation:** a crash or timeout occurs between payment confirmation and delivery/recording.
- **Unjustified retry:** a retry/re-sign is attempted without fresh authorization or new evidence, risking duplicate charge or inconsistent state.

### Why this matters
When the action is consequential, a wrong `ALLOW` can create direct cost (duplicate charge/fulfillment, dispute handling, manual reconciliation). A wrong automatic retry can compound the problem. A safe-but-unexplained `HOLD` can still create operational cost unless reason codes and evidence are auditable.

### CoreGuard fit (reference layer)
CoreGuard Payment Assurance is a **fail-closed decision and verification layer** that sits alongside existing payment infrastructure. It does **not** move funds, custody assets, or replace Stripe/Base/payment processors. It evaluates structured evidence and emits a deterministic decision + reason code + verifiable receipt artifact for the policy decision it made.

In practical terms: payment rails provide payment events/status; CoreGuard provides an evidence-bound decision gate before a consequential action or retry is allowed.

## B. Buyer and economic stakeholder map

| Role | Typical responsibility | Why they care | Plausible category (not a customer) |
|---|---|---|---|
| Economic buyer | Budget/ROI/risk owner | Avoidable loss, dispute cost, operational risk, auditability | Fintech/payments product owner; platform GM; risk/compliance-led business owner |
| Technical buyer | Architecture/integration decision | Fit with existing rails, APIs, idempotency, evidence model | Payments/platform engineering lead; agent-platform architect |
| Operational owner | Day-to-day runbooks and reconciliation | Fewer manual reviews, clearer HOLD reasons, safer retries | Payments ops/reconciliation/support operations |
| Security/compliance stakeholder | Control design and evidence | Fail-closed behavior, audit trail, key/trust model, change control | Security engineering, risk, compliance, internal audit |
| Integration partner | Delivery/distribution channel | Repeatable integration pattern, clear boundaries, support model | Payment integrator, SI, AI orchestration platform, wallet/commerce platform |
| End user | Receives product/action outcome | Fewer duplicate charges/deliveries and faster safe resolution | Merchant/customer/agent user (indirect) |

**Note:** Categories above are prospective. No organization listed is a customer, partner, or endorser.

## C. Use-case economics (measurement framework)

CoreGuard does **not** publish ROI percentages or savings claims. A buyer should measure value using their own baseline.

### Cost categories to measure
1. **Duplicate charges / refunds** — direct financial reversals, fees, chargeback exposure.
2. **Duplicate fulfillment / over-delivery** — goods/services delivered twice (e.g., duplicate contract snapshot delivery, duplicate entitlement).
3. **Incorrect fulfillment** — action taken on wrong/mismatched intent (amount/payee/asset/intent drift).
4. **Unjustified retries** — retries without fresh auth/new evidence causing duplicate or conflicting operations.
5. **Manual reconciliation** — staff time to resolve unknown/ambiguous states.
6. **Support and dispute handling** — tickets, customer communications, escalations.
7. **Interrupted-operation recovery** — engineering/ops time to recover after timeout/crash between payment and action.

### Baseline data template (customer-provided)

| Input (customer-provided) | Symbol | Example format | Notes |
|---|---|---|---|
| Eligible transactions/actions in period | T | count/period | Define scope clearly |
| Duplicate-event incidents | N_dup | count/period | Webhook replay/duplicate processing |
| Ambiguous/unknown outcome incidents | N_amb | count/period | Missing/stale/conflicting evidence |
| Unjustified retry incidents | N_retry | count/period | Retry without fresh auth/new evidence |
| Duplicate fulfillment incidents | N_fulfill | count/period | Consequential action executed twice |
| Avg direct cost per duplicate fulfillment/charge incident | C_fulfill | currency | Include refunds/fees/write-offs |
| Avg manual review minutes per ambiguous incident | M_amb | minutes | Ops/reconciliation time |
| Fully loaded hourly ops cost | C_ops | currency/hour | Customer finance input |
| Avg support/dispute cost per incident | C_support | currency | Optional but recommended |
| Recovery incidents (interrupted operations) | N_rec | count/period | Crash/timeout between pay and action |
| Avg recovery cost per incident | C_rec | currency | Engineering/ops/support blend |

### Formulas (hypotheses, not claims)

- **Duplicate/incorrect-action avoidable cost hypothesis** = `N_fulfill × C_fulfill`
- **Manual reconciliation cost hypothesis** = `(N_amb × M_amb / 60) × C_ops`
- **Support/dispute cost hypothesis** = `(N_amb + N_dup + N_retry) × C_support` (only if tracked)
- **Recovery overhead hypothesis** = `N_rec × C_rec`
- **Total measured avoidable-cost hypothesis** = sum of selected categories above.

### Measurement rules
- Use a defined baseline period and same scope before/after pilot.
- Count only incidents with evidence (logs, receipts, tickets, ledger records).
- Separate "prevented by policy" from "needs manual review" outcomes.
- Do not attribute savings without a control/baseline and agreed counting rules.
- Treat all outputs as hypotheses until validated with customer data.

## D. Evidence-to-value matrix

| Capability | Existing reference evidence (this repo) | Business risk addressed | Measurement method | Remaining proof required | Status |
|---|---|---|---|---|---|
| Payment-intent binding (amount/payee/asset/intent/authorization) | `packages/payment-assurance/evidence-contract.mjs`; 0XCON PoC cases (amount/intent mismatch fail-closed) in `examples/x402-0xcon-contract-snapshot/` | Wrong payment used for wrong action; retry drift | Count mismatches detected; verify no ALLOW on mismatch | Real rail field mapping; production schema/integration | VERIFIED (reference/synthetic) |
| Evidence authenticity (signature verification) | Ed25519 signed receipts/evidence verification in `packages/payment-assurance`; 0XCON PoC verifies CoreGuard receipt signatures | Tampered/forged evidence accepted | Signature verification pass/fail logs; tamper tests | Real trust anchors, key custody/rotation, upstream signing/attestation | VERIFIED (reference/synthetic) |
| Evidence freshness / validity window | Temporal/freshness controls in assurance logic; stale/expired cases in 0XCON PoC | Stale evidence authorizing action | Stale/expired-event hold rate; time-window test cases | Real time sources, clock-skew policy, rail timestamps | VERIFIED (reference/synthetic) |
| Replay/idempotency (duplicate event handling) | Replay guards (`index.mjs`, `replay-cas.mjs`), 0XCON PoC duplicate webhook/event and delivery cases | Duplicate processing / double execution | Duplicate events received vs duplicate actions executed | Distributed/idempotency semantics in production infra | VERIFIED (reference/single-host) |
| Ambiguous/conflicting outcomes | 0XCON PoC HOLD cases (missing webhook, interrupted/ambiguous/conflict); fail-closed model | Unsafe action under uncertainty | Ambiguous incidents routed to HOLD with reason codes | Real incident taxonomy and operator runbooks | VERIFIED (reference/synthetic) |
| Duplicate fulfillment prevention | 0XCON PoC separates webhook dedupe vs delivery dedupe vs settlement; settled-but-delivered denied | Double delivery/entitlement | Duplicate delivery attempts blocked; delivery-once audit | Integration with real fulfillment system | VERIFIED (reference/synthetic) |
| Signed receipt verification (independent) | `verify-receipt.mjs` / `verify-receipt.py`; PoC verifier path | No auditable decision record | % decisions with verifiable receipt; independent verification result | Operational key management and receipt retention policy | VERIFIED (reference/synthetic) |
| Interrupted-operation recovery | Fail-closed/HOLD behavior and replay controls in reference model; scenario design in PoC scope | Double execution or lost decision after crash/timeout | Recovery drills; duplicate-on-restart rate | Full PREPARED→EXECUTING→COMPLETED recovery lifecycle implementation and tests | NOT_BUILT |
| Settlement evidence (rail-authoritative) | Generic evidence contract slots; synthetic Stripe-shaped evidence in PoC | Action taken without real settlement proof | Reconciliation against authoritative rail records | Real Stripe/Base authoritative evidence, webhook/authenticity/finality | NOT_VERIFIED |
| Rail-specific integration (Stripe/Base) | Synthetic Stripe-shaped reference only; no live connector | Integration mismatch/risk | Sandbox integration test matrix | Live/sandbox connector implementation, credentials, security review | NOT_BUILT (live/sandbox integration) |

## E. Pilot design (staged, narrowly scoped)

### Stage 0 — Published reference evaluation (no production access)
- **Inputs:** this repo, reference docs, synthetic PoC, decision receipts, test evidence.
- **Deliverables:** buyer-side technical review memo; mapping of buyer workflow to reference evidence contract; go/no-go decision.
- **Acceptance criteria:** buyer confirms scope fit and understands boundaries/limitations.
- **Responsibilities:** CoreGuard provides materials; buyer provides review.
- **Exclusions:** no live data, no credentials, no production changes.
- **Authorization:** none beyond normal repo access.
- **Go/no-go:** proceed only if buyer identifies a concrete workflow and measurable baseline.

### Stage 1 — Customer-sponsored synthetic/redacted evidence validation
- **Inputs:** synthetic or redacted evidence samples; agreed case matrix; written scope.
- **Deliverables:** field mapping, deterministic replay/verification run, gap report, reason-code catalog.
- **Acceptance criteria:** agreed cases produce deterministic decisions; missing/ambiguous/conflicting/stale inputs fail closed as specified.
- **Responsibilities:** buyer provides sanitized evidence schema/samples and reviewer; CoreGuard implements reference mapping and runs.
- **Exclusions:** no real-money movement, no production keys, no live webhook endpoint.
- **Authorization:** written pilot scope + data-handling terms.
- **Go/no-go:** proceed only if evidence contract and case matrix are complete.

### Stage 2 — Funded sandbox integration (separately authorized)
- **Inputs:** sandbox credentials (buyer-controlled), sandbox webhook/event samples, agreed SLOs/thresholds.
- **Deliverables:** sandbox adapter, signed receipts, idempotency/replay evidence, operator runbook draft.
- **Acceptance criteria:** agreed pass/fail matrix in sandbox; no duplicate fulfillment in tested scenarios; fail-closed on unknown/conflict.
- **Responsibilities:** buyer owns sandbox accounts/credentials and workflow owner sign-off; CoreGuard delivers integration/reference code per scope.
- **Exclusions:** production traffic, real-money settlement, production KMS/HSM claims.
- **Authorization:** separate funded written agreement and security review.
- **Go/no-go:** production-readiness assessment only after sandbox evidence and risk review.

### Stage 3 — Production-readiness assessment (separately authorized)
- **Inputs:** security review, key management design, runbooks, monitoring, DR/recovery plan, legal/compliance review.
- **Deliverables:** readiness report with NOT_PROVEN/BLOCKED items.
- **Acceptance criteria:** all agreed controls evidenced; no unresolved critical integrity gap.
- **Responsibilities:** joint; buyer owns production systems and approvals.
- **Exclusions:** no automatic go-live.
- **Authorization:** separate production agreement.
- **Go/no-go:** explicit written production authorization.

## F. Acceptance metrics (measurable, thresholds agreed later)

| Metric | Definition | How measured | Threshold |
|---|---|---|---|
| Duplicate event handling | Duplicate webhook/event IDs do not create duplicate decisions/actions | Replay/idempotency test logs and receipts | Agreed with customer baseline before pilot |
| Duplicate fulfillment prevention | Consequential action executes at most once per authorized intent | Delivery/action ledger vs decision receipts | Agreed with customer baseline before pilot |
| Ambiguous outcome handling | Missing/conflicting/ambiguous evidence yields HOLD (or defined deny) with reason code | Case matrix results; production-like incident replay | Agreed with customer baseline before pilot |
| Retry authorization | Retry allowed only with required fresh auth/new evidence per policy | Decision logs for retry scenarios | Agreed with customer baseline before pilot |
| Evidence authenticity/freshness | Invalid signature/stale evidence rejected/fail-closed | Verification logs; negative tests | Agreed with customer baseline before pilot |
| Payment-intent binding | Amount/payee/asset/intent mismatch never ALLOWed | Binding test cases and logs | Agreed with customer baseline before pilot |
| Independent receipt verification | Decision receipt can be independently verified | Verifier outputs (JS/Python/reference) | Agreed with customer baseline before pilot |
| Crash/interruption recovery | Interrupted operation does not cause duplicate or unsafe action | Controlled interruption/restart drills | Agreed with customer baseline before pilot |

**Threshold rule:** Do not set numeric targets before a baseline. The buyer and CoreGuard must agree on thresholds using real workflow volume, risk tolerance, and evidence quality.

## G. Commercial models

| Model | Who pays | Buyer receives | Customer relationship owner | Support responsibilities | IP boundaries | Renewal/usage | Risks/prerequisites |
|---|---|---|---|---|---|---|---|
| Fixed-fee, milestone-funded PoC | Prospective buyer/sponsor | Defined scope, case matrix, mapping, run/report, go/no-go | Buyer; CoreGuard delivers scoped work | Per SOW | CoreGuard background IP retained; project deliverables per written SOW | One-time milestones | Requires clear scope, data handling, acceptance criteria |
| Annual enterprise license | Enterprise buyer | Contractual license/support terms for agreed scope | CoreGuard or contracting party per agreement | Per support/SLA terms (only if agreed) | No IP transfer by default | Annual renewal | Requires legal/procurement/security review |
| Usage-based API pricing | Platform/buyer | Metered access to agreed service/API scope | Provider per agreement | Provider/operator per agreement | API/service terms; background IP retained | Usage-based | Requires production service definition (NOT_BUILT here) |
| Embedded/OEM licensing | Platform vendor | Right to embed agreed components under terms | Vendor owns end-customer relationship unless agreed otherwise | Split by contract (platform first-line; CoreGuard second-line possible) | Strict license boundaries; no background IP transfer | Term + volume/royalty | Requires clear support split, branding, liability boundaries |
| Referral arrangement | Usually no upfront fee; referral fee/commission if agreed | Introduction/commercial lead routing | Receiving party owns delivery relationship as agreed | None beyond intro unless agreed | No IP license implied | Per referral agreement | Needs clear attribution and no implied endorsement |
| Reseller/distribution agreement | Reseller/partner channel | Resale/distribution rights per territory/segment | Reseller may own customer relationship per contract | Reseller first-line; CoreGuard per support agreement | License/sub-license limits explicit | Term/renewal | Needs training, support, pricing controls |
| Joint commercial offering | Jointly agreed | Defined combined offering | Defined in agreement | Shared/split per agreement | Each party retains background IP | Per agreement | Requires governance, liability, revenue share, exit terms |
| Separately scoped strategic collaboration | As separately agreed | Specific co-development/commercial exploration deliverables | Per agreement | Per agreement | Written IP/data/confidentiality terms required | Milestone/term | Must avoid implied exclusivity, control, or endorsement |

**Binding-pricing rule:** No binding prices are published here. Commercial terms require written scope and agreement.

## H. Partner distribution strategy (no existing agreements)

Possible channels (prospective):
- **Payment providers / fintech integrators:** referral, reseller, or embedded verification component for risk-sensitive workflows.
- **AI orchestration platforms:** embedded/OEM decision gate before agent-initiated payment or fulfillment actions.
- **Security consultancies:** assessment + integration advisory with CoreGuard as reference/implementation component where agreed.
- **Wallet / agent-commerce ecosystems:** scoped integration for idempotent decision receipts and fail-closed retry controls.
- **Enterprise software vendors:** OEM licensing for workflow-specific assurance.

**Distribution modes (distinct):**
- **Referral:** introduce opportunity; no delivery obligation by referrer.
- **Resale/distribution:** partner resells under contract.
- **Embedded licensing:** partner embeds technology under license.
- **Co-selling:** parties sell together with defined roles.

No channel above implies an existing agreement, endorsement, or certification.

## I. Intellectual property and governance

- CoreGuard retains background IP in its verification engine, protocols, SDKs, documentation, and existing reference technology.
- Partners/customers retain their existing product, platform, data, and operational IP.
- Project-specific deliverables, licenses, data rights, confidentiality, support obligations, trademarks, and exclusivity (if any) require written agreement.
- No exclusivity, no ownership transfer, and no implied license beyond what is explicitly agreed.

## J. Limitations and claims discipline

- No live Stripe integration unless independently implemented and verified.
- No live Base integration unless independently implemented and verified.
- No real-money processing in this reference scope.
- No production KMS/HSM claim.
- No independent security certification claim.
- No distributed HA claim without evidence.
- No customer adoption, revenue, or partner endorsement claim.
- Cryptographic verification proves integrity/authenticity **relative to trusted keys and verified bytes**; it does **not** independently establish that an upstream business fact is true.
- `VERIFIED != SAFE`. `PASS != SAFE`. `UNKNOWN != ALLOW`.

## K. Executive decision page

- **Problem:** Payment status is not always sufficient evidence for a consequential action; duplicates, ambiguity, stale evidence, and interrupted flows create avoidable risk.
- **Proposed product:** CoreGuard Payment Assurance as a fail-closed decision/receipt verification layer alongside existing payment rails.
- **Measurable value hypothesis:** reduce avoidable duplicate/ambiguous/retry/reconciliation cost; validate with customer-provided baseline data.
- **Smallest commercially meaningful pilot:** Stage 1 (sponsored synthetic/redacted evidence validation) with written case matrix and pass/fail criteria.
- **Funding path:** milestone-funded PoC, then license/OEM/API/commercial agreement if evidence supports it.
- **Possible recurring relationship:** annual license, usage/API, embedded/OEM, or support/maintenance (separately agreed).
- **Decision required:** identify one workflow, one owner, baseline metrics, and authorization for a narrowly scoped written pilot.

## Related documents
- [Payment Assurance package](../../packages/payment-assurance/README.md)
- [Integration kit](./INTEGRATION-KIT.md)
- [PoC proposal template](./POC-PROPOSAL.md)
- [0XCON compatibility mapping](./0XCON-COMPATIBILITY-MAPPING.md)
- [0XCON Stripe PoC scope](./0XCON-STRIPE-POC-SCOPE.md)
