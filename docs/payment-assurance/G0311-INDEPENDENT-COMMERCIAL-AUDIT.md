# G-031.1 Independent Commercial Evidence Audit

## 1. Baseline (verified)

- Original repo preserved: `C:\REPO X\CoreGuard` on `fix/0xcon-poc-p0-gaps` @ `b8f5157a05defe5a7dd7a7e95a2939cd6c4f305b` (same 6 modified + 1 untracked; unchanged).
- PR #295 preserved/unchanged (no merge/push): head `2218c1006cf694e42f1c122d13a0dac4c3aec630`, base `main` @ `3ddeef746a4f63731f0bb0683d8e142144020d22`, MERGEABLE/BLOCKED (REVIEW_REQUIRED), CI checks SUCCESS at audit time.
- Disposable G-031 worktree (valid): `C:\Users\dell\AppData\Local\Temp\opencode\coreguard-g031-commercial`, branch `g031/commercial-capability-pack`, HEAD `2218c1006cf694e42f1c122d13a0dac4c3aec630`.
- Working tree status before audit report creation: only the 6 untracked G-031 docs (no tracked modifications).

## 2. Documents reviewed (complete)

1. `docs/payment-assurance/COMMERCIAL-CAPABILITY-MAP.md` (8700 bytes)
2. `docs/payment-assurance/FIRST-CUSTOMER-DISCOVERY-KIT.md` (4120 bytes)
3. `docs/payment-assurance/INCREMENTAL-VALUE-EVALUATION.md` (3479 bytes)
4. `docs/payment-assurance/BEYONDGLOBAL-COLLABORATION-FRAMEWORK.md` (2597 bytes)
5. `docs/payment-assurance/CONTRACT-SNAPSHOT-ASSURANCE-OFFER.md` (3341 bytes)
6. `docs/payment-assurance/BEYONDGLOBAL-PARTNER-BRIEF.md` (3393 bytes)

All read in full.

## 3. Technical claim-by-claim findings

Evidence references (code/tests inspected): `packages/payment-assurance/index.mjs`, `evidence-contract.mjs`, `assurance-controls.mjs`, `replay-cas.mjs`, `cli.mjs`, `README.md`; `examples/x402-0xcon-contract-snapshot/run.mjs`; `test/integrations/x402-0xcon-contract-snapshot-poc.test.mjs`; `docs/payment-assurance/COMMERCIAL-PILOT-TECHNICAL-GAPS.md`.

| Claim (doc) | Implementation evidence | Test/evidence | Status assessment | Finding |
|---|---|---|---|---|
| Ed25519 receipt signing/verification exists | `signReceiptEd25519` / `verifyReceiptEd25519` / `normalizeTrustRegistry` exported in `index.mjs` (lines ~250/280/289). PoC uses sign+verify. | `x402-0xcon-contract-snapshot-poc.test.mjs` asserts `receiptVerified===true` for all cases. | Accurate as reference/synthetic. | OK, but docs should keep "reference/synthetic; key custody/rotation not production-proven" explicit (cap map does). |
| HMAC evidence signature verification exists | `verifyEvidenceAuthenticity` supports `hmac-sha256` with timing-safe compare and required key. | Code-present; PoC primarily exercises Ed25519 receipt path. | PARTIALLY_VERIFIED. | Minor gap: brief/cap mention HMAC path but do not cite a specific HMAC-focused test. Wording should remain "code path exists; reference-tested" not "proven in all contexts". |
| Manifest pinning verifies bytes/file hashes; optional expected pin | `verifyPinnedManifest` checks manifest readability/json/entries and file hashes; requires pin when `requirePin`; mismatches fail closed. | Code-present. | Accurate. | OK. Cap map correctly says "optional expected manifest SHA-256 pin". |
| Intent/authorization binding (amount/payee/asset/intent) | `checkIntentAuthorizationBinding` in `evidence-contract.mjs`. PoC denies/holds on mismatch. | `payment-assurance-evidence-contract.test.mjs` exists; PoC asserts `cs-07-amount-mismatch` DENY. | Accurate (reference/synthetic). | OK. |
| Evidence authenticity / digest binding | `verifyEvidenceAuthenticity` validates shape/time/digest binding and optional signatures. | Code-present; PoC uses provenance/shape checks. | Accurate as reference. | OK. |
| Replay/idempotency guard fail-closed on conflict | `createReplayGuard` returns conflict/no-exec on different digest same key. File guard stores/locks/fails closed on corrupt/unreadable store. | PoC shows duplicate webhook/delivery handling. | Accurate (single-host/reference). | OK. Must not imply distributed concurrency solved. |
| Webhook/event dedupe vs fulfillment dedupe separated | `gateDelivery` uses `evt:` key for event store and `deliver:` key for delivery store. | PoC test: `cs-02-duplicate-webhook-event` DENY DUPLICATE_WEBHOOK_EVENT; `cs-03-settled-but-delivery-already-issued` DENY DUPLICATE_DELIVERY. | Accurate (reference). | Strong evidence. Good. |
| Retry/expiry/fresh-auth controls | PoC checks temporal/authorization validity and unjustified retry cases. | PoC: `cs-09-unjustified-retry-expired-auth` HOLD; `cs-10-settled-no-second-charge` DENY. | Accurate (reference). | OK. |
| Crash recovery lifecycle PREPARED->EXECUTING->COMPLETED | Not implemented in `assurance-controls.mjs` (no PREPARED/EXECUTING/COMPLETED symbols). | No lifecycle test. | NOT_BUILT. | Docs correctly state NOT_BUILT. Good. |
| "Independent receipt verification" | `verifyDecisionReceipt` verifies digest/id deterministically; Ed25519 verify can be done by any party with receipt+trusted key. No independently deployed third-party service. | PoC verifies receipts. | PARTIALLY_VERIFIED / wording risk. | **Medium:** "independent receipt verification" can be misread as independent third-party verifier/service. Clarify "independently reproducible verification by any party with receipt and trusted keys (reference verifier/scripts)". |
| Trusted time/freshness | `evaluateTemporalConsistency` checks skew/future/stale/expiry using provided `now`/timestamps. | Code-present; PoC uses fixed `now`. | PARTIALLY_VERIFIED. | OK but docs must not imply trusted time source exists in production. |
| Payment authorization vs settlement/finality | PoC uses synthetic "LANDED/SETTLED-like" evidence and explicitly states reference-only/not settlement. | PoC and gaps register. | NOT_VERIFIED for real settlement/finality. | OK; brief/cap map mention limitation. Offer should avoid any "confirmed payment" language that implies real settlement proof. |
| CoreGuard controls/authorizes actual financial execution | No fund movement code; receipts/decisions are policy artifacts. | Code/docs. | Accurate. | OK. No doc claims fund movement. |

## 4. Commercial claim findings

| Check | Result | Finding |
|---|---|---|
| $99 described as 0XCON Contract Snapshot workflow context, not CoreGuard pricing | PASS | Offer explicitly states "$99 0XCON Contract Snapshot is a referenced workflow/example context, not CoreGuard service pricing". |
| No customer/prospect implied to have agreed | PASS | Discovery kit states "No claims: no prospects, no interest..." Framework/brief non-binding. |
| No BeyondGlobal endorsement/partnership implied | PASS | All docs say non-binding/no endorsement/no agreement implied. |
| No funding commitment implied | PASS | "Funded pilot" only as conditional written stage. |
| Referral/co-sell/reseller/licensing/revenue remain proposals until signed | PASS | Framework states separate written agreements; no percentages/terms. |
| No ROI/savings figure presented without reproducible baseline | PASS | Eval protocol forbids ROI without baseline; offer states "no guaranteed savings". |
| Proposed pilot has no implied production commitment | PASS | Offer/framework explicitly exclude production deployment/real-money/live prod connector. |
| Customer-specific work requires written authorization and funding | PASS | Offer/framework require written scope/authorization/funded engagement where applicable. |

## 5. Adversarial commercial review

### Reviewer A — Technical buyer (CTO/security engineer)
- **Strongest argument:** Reference code/tests show concrete fail-closed decisioning, event-vs-delivery dedupe, and verifiable receipts for a narrow workflow.
- **Strongest objection:** No live Stripe webhook signature verification, no authoritative settlement evidence, no distributed idempotency/HA, no crash-recovery lifecycle, no production KMS/HSM.
- **Missing evidence:** Real sandbox integration, real event schema mapping, key management/rotation, durable state store, operational runbooks/SRE controls.
- **What would prevent approval:** Any claim of production readiness or "drop-in" Stripe safety; lack of threat model for real deployment.
- **What would make it attractive:** Narrow funded sandbox PoC with agreed case matrix, reproducible A/B results, and explicit gap closure plan.

### Reviewer B — Economic buyer
- **Strongest argument:** Targets concrete loss categories (duplicate fulfillment, ambiguous outcomes, manual reconciliation) with fail-closed controls.
- **Strongest objection:** No customer baseline, no measured savings, no delivery timeline/price certainty.
- **Missing evidence:** Incident baseline, cost-per-incident, time-to-integrate estimate for scoped sandbox.
- **What would prevent approval:** Unclear scope or perceived custom-engineering risk without funding boundary.
- **What would make it attractive:** One-workflow sandbox evaluation with acceptance criteria, fixed written scope, and measurable before/after case outcomes.

### Reviewer C — Strategic partner (BeyondGlobal)
- **Strongest argument:** Nonexclusive, complement-not-replacement positioning; BeyondGlobal retains IP/customer relationships; CoreGuard disclaims independent certification.
- **Strongest objection:** Capability overlap unknown (NOT_ASSESSED) and integration value unproven on real 0XCON/BeyondGlobal flow.
- **Missing evidence:** BeyondGlobal-side control mapping, real workflow sample, willingness of a buyer with budget.
- **What would prevent approval:** Any exclusivity/IP transfer pressure or implied endorsement/public claim.
- **What would make it attractive:** Low-risk discovery with correction-friendly capability map and a customer-funded pilot where intro source is recorded.

## 6. Cross-document consistency

- **Consistent:** non-binding/no-endorsement/no-production/real-money boundaries; $99 context note; NOT_ASSESSED for BeyondGlobal; fail-closed posture; A/B evaluation need.
- **Minor inconsistencies (non-blocking):**
  1. "Independent receipt verification" wording can be interpreted as third-party independent service; G-030 gap register uses "Independent verifier boundary" = PARTIALLY_VERIFIED with deployment boundary caveat. Align wording.
  2. Brief says "receipts verified" (true in PoC) but should keep "reference/synthetic PoC" adjacent in same sentence for skimmers.
  3. Discovery kit/eval protocol reference "buyer-value doc" textually (not a markdown link) — not broken, but could be linked for usability.
  4. Capability map cites "other payment-assurance tests under test/" generically; acceptable but less auditable than naming tests.

## 7. Publication quality

- **Markdown formatting:** readable tables/headings/lists; no obvious broken syntax.
- **Relative links:** no markdown links in the 6 docs (`[]()` none found) — therefore no broken relative links. (Also means fewer navigation aids.)
- **Repo paths:** referenced paths exist (`packages/payment-assurance/*`, `examples/x402-0xcon-contract-snapshot/*`, test files named).
- **Repetition:** minor repetition of boundaries (acceptable for safety).
- **Ambiguity/jargon:** generally controlled; "independent receipt verification" is the main ambiguous phrase.
- **Superlatives/hype:** none found.
- **Partner brief accuracy:** accurately summarizes the other five docs; slightly compressed on "independent verification" caveat.

## 8. Findings by severity

### Critical
- None.

### High
- None.

### Medium
1. **M1 — "Independent verification" wording ambiguity.** Could be read as independent third-party verifier/service/audit. Needs wording aligned to "independently reproducible by any party with receipt + trusted keys; reference verifier scripts; no independently deployed verifier service/certification claimed".

### Low
1. **L1 — HMAC claim evidence citation is generic.** Code path exists; no named HMAC-specific test cited in cap map/brief.
2. **L2 — Brief compresses reference-only caveat.** "receipts verified" should remain tightly coupled to "reference/synthetic PoC".
3. **L3 — No cross-links between the 6 docs.** Usability issue, not factual error.
4. **L4 — "No-benefit cases" in evaluation is present (good) but could explicitly require reporting them in executive summary.**

## 9. Exact corrections required (smallest docs-only)

1. In `COMMERCIAL-CAPABILITY-MAP.md` and `BEYONDGLOBAL-PARTNER-BRIEF.md`, change "Independent receipt verification" phrasing to "Independently reproducible receipt verification (reference)" and add note: "any party can verify with receipt + trusted keys using reference scripts; no independently deployed verifier service/certification claimed".
2. In brief capability bullet, append "(reference/synthetic PoC; not live Stripe/production)" to the 0XCON PoC bullet.
3. Optionally add cross-links at top/bottom of each doc to the other five (non-substantive).

No code changes. No test suppression. No state repin.

## 10. Publication/readiness decision

- **Initial audit outcome:** `G0311_READY_WITH_NONBLOCKING_ISSUES` (M1 wording tweak recommended before external sharing).
- **Remediation status (G-031.2):** M1 wording corrected in Capability Map and Partner Brief (independently reproducible verification by any party with receipt + required trusted verification material using published reference scripts; no independently deployed verifier service/independent operational control/certification claimed). L2/L3 partially addressed (reference/synthetic caveat tightened; related-doc cross-links added). L1/L4 remain non-blocking.
- **Ready for external sharing with Matthew:** Yes, after human review of the corrected pack (no external contact/publication in this task).

## 11. Remaining limitations

- Live Stripe webhook signature verification / real event mapping NOT_BUILT/NOT_VERIFIED.
- Authoritative settlement/finality NOT_VERIFIED.
- Distributed idempotency/HA NOT_BUILT.
- Durable operation state / crash recovery lifecycle NOT_BUILT.
- Production KMS/HSM, observability/SRE/DR NOT_BUILT.
- Independent security certification NOT_PROVEN.
- Real-money execution NOT_BUILT.
- BeyondGlobal capabilities NOT_ASSESSED.
- No customer baseline/prospect/endorsement/partnership.

## 12. Final recommendation

**Outcome:** `G0311_READY_WITH_NONBLOCKING_ISSUES`.

Recommended next action (authorized, docs-only): apply the 3 small wording/link corrections in the disposable worktree, re-run a quick consistency/link check, then present the corrected pack for human review. Do **not** publish/push/PR/merge/contact externally without explicit authorization. Do not alter production code or tests.
