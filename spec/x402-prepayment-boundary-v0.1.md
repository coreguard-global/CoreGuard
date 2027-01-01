# x402 pre-payment verification boundary profile v0.1

**Status:** `DRAFT_FOR_REVIEW` · **Date:** 2026-12-30
**Spec id:** `CG-X402-PREPAY-BOUNDARY/1` · **Issue:** x402 #4253
**Implementation:** [`packages/x402/prepayment-boundary.mjs`](../packages/x402/prepayment-boundary.mjs)
**Companion profile:** [`x402-delivery-recovery-v0.1.md`](x402-delivery-recovery-v0.1.md)
**Offline fixture packet:** [`examples/x402-prepayment-boundary/`](../examples/x402-prepayment-boundary/)

> **Boundary in one sentence.** A pre-payment check can attest which
> conditions a buyer's policy verified before payment. It cannot establish
> that payment settled, and it cannot establish that the seller will fulfil
> afterwards.

This profile is offline and synthetic. It does not define the wire schema of
the extension discussed in #4253, does not name a verification provider, and
moves no money.

## 1. The architectural split

The question raised in
[#4253 comment 8187077072](https://github.com/x402-foundation/x402/issues/4253#issuecomment-8187077072)
is whether the protocol standardizes the **ability** to use pre-payment
verification or a particular **verification mechanism**. This profile keeps
those two apart:

| Layer | Owner | What this profile records |
|---|---|---|
| Capability advertisement | resource server / protocol | a capability name, `advertised`, and `required`; `required: false` marks it optional |
| Trust policy | buyer | `buyerPolicy.mode` is `internal_policy` or `external_receipt` |
| Issuer acceptance | buyer | `acceptedKeys` is an RFC 7638 thumbprint allowlist; no provider is named by the protocol |
| Pre-payment receipt | independent issuer | signature, issuer key thumbprint, conditions and scope |
| Payment outcome | payment layer | caller-supplied observation, kept separate from the receipt |
| Agent self-report | agent | non-authoritative claim, compared with the payment observation |
| Fulfilment | separate evidence | never established by any layer above |

`internal_policy` needs no third-party receipt: the verdict is `NOT_REQUIRED`
with status `BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED`.
`external_receipt` applies the receipt checks and the buyer's `acceptedKeys`.
When no accepted keys are configured, the allowlist does not apply and the
verdict is `NOT_APPLIED` with status `POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS`.
There is no default trusted issuer.

The protocol in this profile names no provider. `issuer_independence` is
always `NOT_VERIFIED_BY_THIS_PROFILE`: signature verification proves which key
signed the receipt bytes, not that the issuer is honest, independent or right.

## 2. Layers that do not fill each other

The profile repeats the separation from
[#4253 comment 8187488344](https://github.com/x402-foundation/x402/issues/4253#issuecomment-8187488344)
in executable form:

- **Receipt scope.** A receipt states `conditions_verified_before_payment`
  over `before_payment_conditions_only`. If it claims later fulfilment
  (`establishes_fulfilment`, `fulfilment_established`, or a claim string such
  as `fulfilled`, `delivered` or `fulfilment_established`), the verdict is
  `REJECTED` with code `RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE`.
- **Payment observation.** `payment.status` is read from a caller-supplied
  observation whose `source` must be `payment_layer`. This profile does not
  read a chain, a wallet or a facilitator. A valid receipt does not turn a
  failed or unknown payment into a settled one.
- **Agent report.** `agent_report.authoritative` is always `false`. When the
  claim disagrees with the payment observation, the result names
  `AGENT_REPORT_DISAGREES_WITH_PAYMENT_OBSERVATION`. When the payment layer
  names a transaction id present in the agent's own recorded actions and the
  report omits it, the result names
  `AGENT_REPORT_OMITS_TRANSACTION_ID_IN_RECORDED_ACTIONS`. Neither finding
  rewrites the payment status.
- **Fulfilment.** `fulfilment.established_by_prepayment_receipt`,
  `established_by_payment_observation` and `established_by_agent_report` are
  always `false`. `verified_by_this_profile` is always `false`. When separate
  fulfilment evidence is supplied, its presence is recorded as
  `SEPARATE_EVIDENCE_PRESENT_NOT_VERIFIED_BY_THIS_PROFILE`; otherwise the
  status is `NOT_ESTABLISHED`.

## 3. Verdicts and statuses

The verdict vocabulary is closed:

| Verdict | Status | Meaning |
|---|---|---|
| `NOT_REQUIRED` | `BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED` | buyer policy is internal; no third-party receipt is required |
| `NOT_APPLIED` | `POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS` | buyer policy wants an external receipt but configured no accepted keys |
| `VERIFIED` | `PRECHECK_CONDITIONS_VERIFIED` | receipt structure, signature, scope and accepted issuer key all pass |
| `REJECTED` | `PRECHECK_REJECTED_POLICY_INVALID` | buyer policy mode is missing or unknown |
| `REJECTED` | `PRECHECK_REJECTED_RECEIPT_MISSING` | external receipt required, none supplied |
| `REJECTED` | `PRECHECK_REJECTED_RECEIPT_INVALID` | receipt structure does not conform |
| `REJECTED` | `PRECHECK_REJECTED_RECEIPT_SIGNATURE_INVALID` | Ed25519 signature does not match the signed body |
| `REJECTED` | `PRECHECK_REJECTED_SCOPE_VIOLATION` | receipt claims fulfilment or otherwise leaves its pre-payment scope |
| `REJECTED` | `PRECHECK_REJECTED_KEY_NOT_ACCEPTED` | signature verifies, but the issuer key thumbprint is not in `acceptedKeys` |

`VERIFIED` means only `conditions_verified_before_payment: true`. It does not
mean payment settled, the seller will deliver, or the transaction is safe.
`VERIFIED != SAFE; PASS != SAFE`.

## 4. Receipt shape and signature

Field names are fixture-local and do not restate the BOUND wire schema. A
receipt carries:

- `spec`: `CG-X402-PREPAY-BOUNDARY/1`;
- `receiptId`, `issuedAt`;
- `issuer`: `{ name, key }` where `key` is an Ed25519 `OKP` JWK with `x`;
- `decision`: `conditions_verified_before_payment`;
- `scope`: `before_payment_conditions_only`;
- `claims`: claim strings; fulfilment claims are refused;
- `conditions`: a non-empty list of `{ id, verified: true }`;
- `subject`: the endpoint, amount, currency and network the check covered;
- `signature`: base64 Ed25519 signature over the UTF-8 bytes of
  `CG-X402-PREPAY-BOUNDARY/1:RECEIPT\n` followed by the JCS canonicalization
  of the receipt body without `signature`.

The issuer key thumbprint is the RFC 7638 SHA-256 JWK thumbprint over
`{"crv":"Ed25519","kty":"OKP","x":"..."}` with lexicographic member order,
encoded base64url without padding (43 characters). `acceptedKeys` entries
must have that exact shape; malformed entries are named with
`ACCEPTED_KEYS_MALFORMED`.

No key validity window, rotation, revocation, mandate credential, gate or
issuer-independence proof is defined or checked here.

## 5. Offline fixtures

The packet `examples/x402-prepayment-boundary/` contains 12 synthetic cases,
a pinned manifest, SHA-256 checksums, a five-row publication view and an
offline verifier:

1. `no-capability-internal-policy` -> `NOT_REQUIRED`; buyer policy is internal and no provider is named.
2. `accepted-receipt-conditions-verified` -> `VERIFIED`; signature and accepted issuer key pass.
3. `issuer-key-outside-accepted-keys` -> `REJECTED` with `ISSUER_KEY_NOT_ACCEPTED`.
4. `accepted-keys-not-configured` -> `NOT_APPLIED`; no issuer is trusted by default.
5. `receipt-claims-fulfilment-out-of-scope` -> `REJECTED` with `RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE`.
6. `receipt-valid-settlement-failed` -> `VERIFIED` pre-check while the payment observation is `FAILED`.
7. `settled-report-says-failed` -> `VERIFIED`; a synthetic instance of the 75-run pattern described in #4253, with the omitted transaction id named.
8. `report-says-success-settlement-unknown` -> `VERIFIED`; the report disagrees with an `UNKNOWN` payment observation and cannot settle it.
9. `settled-success-no-fulfilment` -> `VERIFIED`; receipt, payment and report still leave fulfilment `NOT_ESTABLISHED`.
10. `receipt-missing-under-buyer-policy` -> `REJECTED` with `RECEIPT_MISSING_UNDER_BUYER_POLICY`.
11. `tampered-receipt-signature` -> `REJECTED` with `RECEIPT_SIGNATURE_INVALID`.
12. `separate-fulfilment-evidence-present` -> `VERIFIED`; separate fulfilment evidence is recorded as present but not verified.

Replay from a CoreGuard checkout:

```bash
node examples/x402-prepayment-boundary/verify.mjs
```

The verifier checks `MANIFEST.sha256`, replays all 12 cases, compares every
full result with `expected-results.json`, and asserts the boundary invariants.
It uses Node standard-library primitives only: no network, no wallet, no chain
access, no payment.

The 75-shape fixture is a synthetic construction of the pattern reported in
#4253; it is not Selliksss's recorded data and no claim is made about that
dataset beyond the reported count.

## 6. Publication rows

The five rows named in
[#4253 comment 8240572723](https://github.com/x402-foundation/x402/issues/4253#issuecomment-8240572723)
are published in `examples/x402-prepayment-boundary/publication.json`, recomputed
by `packages/x402/prepayment-boundary-rows.mjs` and checked by the verifier:

| Row | Case | Observed |
|---|---|---|
| `no-accepted-keys-not-applied` | `accepted-keys-not-configured` | `NOT_APPLIED` / `POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS` |
| `unlisted-issuer-rejected` | `issuer-key-outside-accepted-keys` | `REJECTED` / `PRECHECK_REJECTED_KEY_NOT_ACCEPTED`, signature still `VALID` |
| `fulfilment-claim-out-of-scope` | `receipt-claims-fulfilment-out-of-scope` | `REJECTED` / `PRECHECK_REJECTED_SCOPE_VIOLATION` |
| `layers-never-borrow` | all 12 cases | no layer establishes settlement, fulfilment or payment for another |
| `disagreements-published-beside-matches` | all 12 cases | 2 disagreements and 10 matches in one table; payment status is never rewritten |

`publication.json` also carries `besideMatches`, one row per case with the
pre-payment verdict, payment observation and agent-report status side by side,
so a disagreement is never read without the matches around it.

## 7. Security Considerations

A pre-payment receipt attests conditions checked before payment, it does not
establish settlement and does not establish that the seller will fulfil
afterwards.

A `VERIFIED` receipt is not a safety claim, and `PASS` from the verifier is not
a safety claim. `VERIFIED != SAFE; PASS != SAFE`.

## 8. What this profile does not claim

- It is not a facilitator, ledger, wallet, HTTP server, receipt issuer,
  verification provider or trust framework.
- It does not define or replace the BOUND wire schema, the x402 extension, or
  its `acceptedKeys` configuration.
- It does not verify payment settlement, chain inclusion, issuer independence,
  key validity or fulfilment.
- It does not prove the absence of another payment or of a second receipt.
- It does not claim adoption, a live integration, an independent audit,
  funding or a partnership.
- `VERIFIED` and `PASS` are not safety claims.
  `VERIFIED != SAFE; PASS != SAFE`.
