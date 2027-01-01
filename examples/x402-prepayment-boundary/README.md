# x402 pre-payment verification boundary fixtures

Offline synthetic fixtures for the architectural boundary raised in x402 #4253:
pre-payment verification is a useful optional capability, and a pre-payment
receipt still cannot establish settlement or later fulfilment.

Profile: `CG-X402-PREPAY-BOUNDARY/1`
(`spec/x402-prepayment-boundary-v0.1.md`)
Issue: https://github.com/x402-foundation/x402/issues/4253

This directory follows the two comments that frame the question:

- @igor-vii's architectural split between standardizing the *ability* to use
  pre-payment verification and standardizing one *mechanism* or provider;
- @Selliksss's reading that the protocol can standardize the artifact and the
  check while the trust policy stays with the buyer, and that a receipt cannot
  promise fulfilment.

The fixtures show the split in executable form:

- an optional capability (`required: false`) that names no provider;
- a buyer policy that is either `internal_policy` (`NOT_REQUIRED`) or
  `external_receipt` with an RFC 7638 issuer-key thumbprint allowlist;
- a receipt that can attest only `conditions_verified_before_payment`;
- payment status and agent self-report kept separate from the receipt;
- fulfilment always recorded as not established by a receipt, payment
  observation or agent report.

## Replay

From a CoreGuard checkout pinned to the commit linked in #4253:

```bash
node examples/x402-prepayment-boundary/verify.mjs
```

Verify the file hashes separately from inside this directory:

```bash
cd examples/x402-prepayment-boundary
sha256sum -c MANIFEST.sha256
```

The verifier checks `MANIFEST.sha256`, replays all 12 fixture cases against
the reference evaluator, compares every full result with
`expected-results.json`, recomputes the five-row publication view and compares
it with `publication.json`, and asserts the boundary invariants. It uses Node
standard-library primitives only: no network, no wallet, no chain access, no
payment.

## Cases

| Case | Verdict | Finding |
|---|---|---|
| `no-capability-internal-policy` | `NOT_REQUIRED` | Buyer policy is internal; no third-party receipt is required and no provider is named. |
| `accepted-receipt-conditions-verified` | `VERIFIED` | Signature verifies and the issuer key thumbprint is in `acceptedKeys`; only pre-payment conditions are verified. |
| `issuer-key-outside-accepted-keys` | `REJECTED` | `ISSUER_KEY_NOT_ACCEPTED`; the receipt verifies under its own key, but that key is not accepted by the buyer. |
| `accepted-keys-not-configured` | `NOT_APPLIED` | `POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS`; with no allowlist there is no default trusted issuer. |
| `receipt-claims-fulfilment-out-of-scope` | `REJECTED` | `RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE`; accepted signature, refused claim. |
| `receipt-valid-settlement-failed` | `VERIFIED` | Pre-check conditions verified while the separate payment observation says failed. |
| `settled-report-says-failed` | `VERIFIED` | Synthetic 75-run shape: payment settled with a transaction id in recorded actions; the report says failed, disagrees, and omits the id. |
| `report-says-success-settlement-unknown` | `VERIFIED` | The report says success while payment is unknown; it is non-authoritative and cannot settle it. |
| `settled-success-no-fulfilment` | `VERIFIED` | Receipt, settled payment and agreeing report still leave fulfilment `NOT_ESTABLISHED`. |
| `receipt-missing-under-buyer-policy` | `REJECTED` | `RECEIPT_MISSING_UNDER_BUYER_POLICY`; external receipt required, none supplied. |
| `tampered-receipt-signature` | `REJECTED` | `RECEIPT_SIGNATURE_INVALID`; accepted issuer key, signature does not match the signed body. |
| `separate-fulfilment-evidence-present` | `VERIFIED` | Separate fulfilment evidence is recorded as present, not verified and not promoted into the pre-check. |

## Five-row publication view

`publication.json` is the machine-generated view named in
[#4253 comment 8240572723](https://github.com/x402-foundation/x402/issues/4253#issuecomment-8240572723).
It publishes five rows and checks each one against the replayed results:

| Row | Observed | Match |
|---|---|---|
| `no-accepted-keys-not-applied` | `NOT_APPLIED` / `POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS`; no issuer accepted by default | `true` |
| `unlisted-issuer-rejected` | `REJECTED` / `PRECHECK_REJECTED_KEY_NOT_ACCEPTED`; receipt signature still `VALID` | `true` |
| `fulfilment-claim-out-of-scope` | `REJECTED` / `PRECHECK_REJECTED_SCOPE_VIOLATION`; fulfilment `NOT_ESTABLISHED` | `true` |
| `layers-never-borrow` | all 12 cases: no layer establishes settlement, fulfilment or payment for another | `true` |
| `disagreements-published-beside-matches` | 2 disagreements and 10 matches in one table; payment status unchanged | `true` |

`besideMatches` lists every case with pre-payment verdict, payment observation,
agent-report claim and agent-report status on the same row. Disagreements are
published beside matches, not in a separate failure report.

## What the result records

Every case result records:

- `verdict`: `NOT_REQUIRED`, `NOT_APPLIED`, `VERIFIED` or `REJECTED`;
- `prepayment`: status, policy mode, whether policy was applied, accepted key
  count, key acceptance, conditions count, and explicit
  `establishes_settlement: false` / `establishes_fulfilment: false`;
- `architecture`: capability advertisement, `trust_policy_owner: "buyer"`,
  `protocol_names_provider: false`, accepted-keys mode, and
  `issuer_independence: "NOT_VERIFIED_BY_THIS_PROFILE"`;
- `receipt`: presence, structure, signature result, issuer key thumbprint,
  scope check, fulfilment claim hits and buyer-policy acceptance;
- `payment`: separate caller-supplied payment-layer observation with
  `chain_verified_by_this_profile: false`;
- `agent_report`: claim, transaction id, agreement with the payment
  observation, whether the transaction id appears in recorded actions, and
  whether the report omits it;
- `fulfilment`: always not established by the layers above, with separate
  evidence presence recorded but never verified here.

`VERIFIED` on a receipt is not a statement about payment settlement, seller
behaviour or safety. `VERIFIED != SAFE; PASS != SAFE`.

Security Considerations, as agreed in #4253: a pre-payment receipt attests
conditions checked before payment, it does not establish settlement and does
not establish that the seller will fulfil afterwards.

## Files

- `fixtures/cases.json`: synthetic capability, buyer policies, signed
  receipts, payment observations, agent reports and fulfilment markers.
- `expected-results.json`: pinned full result for each case.
- `publication.json`: pinned five-row publication view and the
  `besideMatches` table.
- `verify.mjs`: manifest check, replay, publication check and invariant
  verifier.
- `MANIFEST.sha256`: SHA-256 for this bundle, the profile implementation,
  the publication module, companion module and both specs.

Receipts are signed with throwaway fixture keys whose public JWKs are in
`fixtures/cases.json`. Private keys are not part of the bundle.

## Boundary

This bundle is synthetic offline evidence for one boundary only. It does not
verify settlement, chain inclusion, issuer independence, key validity,
delivery, fulfilment, refunds or semantic correctness. It names no provider
and claims no adoption, live integration, audit, funding or partnership.

Profile: `spec/x402-prepayment-boundary-v0.1.md`
Implementation: `packages/x402/prepayment-boundary.mjs`
Companion: `spec/x402-delivery-recovery-v0.1.md`
