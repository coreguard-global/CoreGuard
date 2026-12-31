# x402 delivery recovery — portable outcome evidence profile v0.1

**Status:** `DRAFT_FOR_REVIEW` · **Date:** 2026-12-29
**Spec id:** `CG-X402-DR/1` · **Issue:** x402 #4774
**Implementation:** [`packages/x402/delivery-recovery.mjs`](../packages/x402/delivery-recovery.mjs)
**Portable vectors:** [`x402-delivery-recovery-v0.1.json`](x402-delivery-recovery-v0.1.json)
**Executable vectors:** [`test/integrations/x402-delivery-recovery.test.mjs`](../test/integrations/x402-delivery-recovery.test.mjs)

> **Boundary in one sentence.** This profile makes a recovery outcome
> checkable by the buyer. It does not run the merchant's lease, call a chain,
> move money, or decide whether the delivered work is good.

## 1. The edge this profile closes

The #4774 thread agrees on the lifecycle (`paid_delivery_pending → delivered
XOR refunded`), on leases with fencing, and on the need for a portable outcome.
It also names the part that is still missing: if only the seller signs the
recovery receipt, the buyer has to trust the seller. And if "delivered" only
means the stored file re-hashes, an intact JSON with a missing field still
passes.

This profile separates three claims that must not share a signature:

1. **The seller's assertion** — an Ed25519 signature over the outcome record.
2. **The chain's citation** — the settlement reference a stranger can re-read,
   including the event index, finalized height and observed tip.
3. **The buyer's terms** — a canonical request digest and an optional
   acceptance-criteria digest committed before payment.

A signature over all three makes the seller's claim portable. It does not
turn the seller's signature into a chain proof. The citation is what the buyer
checks cold.

## 2. Normative rules

### 2.1 Recovery identity is held before payment

- The recovery key MUST be derived from the payment credential the buyer holds
  **before** sending the request: `(from, authorization.nonce)` for exact EVM,
  the scheme nonce for another rail, or the equivalent signed credential.
- `txHash` and server-generated `orderId` MUST NOT be the recovery identity.
  They may be lookup hints or settlement references. A transaction can carry
  several payments, and in a dropped-response case the client never sees the
  hash.
- `extensions["payment-identifier"].info.id` is an **alias**, not identity. At
  first settlement it MUST be bound atomically to
  `(merchantScope, paymentIdentifier) → credential digest + request digest`.
  Presenting the same alias with a different credential digest or request must
  fail with `409 recovery_binding_mismatch`, never return the first buyer's
  outcome and never overwrite the binding.
- The credential digest is **scheme-defined**. The verifier returns
  `{scheme, network, payer, digestAlgorithm, credentialDigest}`. Post-broadcast
  fields such as `txHash`, consensus timestamp or receipt status MUST NOT be
  inside the credential digest.

### 2.2 Request terms are byte-exact

- `requestDigest` MUST be SHA-256 over RFC 8785 JCS of the canonical request
  terms.
- A retry with a different non-empty body MUST fail with
  `409 recovery_binding_mismatch` and `bindingField: "requestDigest"`.
- A semantically identical request serialized differently (key order,
  whitespace, unicode normalization already applied by JSON) MUST produce the
  same digest. Implementations MUST reject duplicate keys, non-finite numbers
  and unpaired surrogates before admission.
- Authentication and entitlement MUST run before any binding mismatch is
  disclosed. Unknown alias and wrong owner MUST be indistinguishable to an
  unauthenticated caller.

### 2.3 The outcome record carries a cold-checkable citation

A conforming record MUST carry:

- `binding`: `merchantScope`, `paymentIdentifier`, credential fields,
  `requestDigest`, and optional `acceptanceDigest`;
- `settlement`: `chainId`, `txHash`, `eventIndex`, `finalizedHeight`,
  `observedTipHeight`, `asset`, `payee`, `amountAtomic`, and the scheme nonce
  when the scheme binds one;
- `outcome`: `delivered` with an artifact digest, byte length, media type,
  `availability` and `servedFromRecord`; or `refunded` with a refund settlement
  reference and the persisted idempotency key;
- `signer`: algorithm `Ed25519` and key id (SHA-256 of SPKI DER);
- `signature`: base64 Ed25519 over `CG-X402-DR/1:OUTCOME\n` + JCS of the
  record without `signature`.

`finalizedHeight` MUST NOT exceed `observedTipHeight`. A citation whose
finalized height is above the observed tip is not a citation.

### 2.4 Delivered is not available, and delivered XOR refunded

- `delivered` and `refunded` are mutually exclusive terminal outcomes. A record
  with both branches, or neither, MUST be rejected.
- `availability` is a separate field. `delivered + missing` is a valid record
  of a terminal delivery whose bytes are currently unavailable. It MUST NOT
  rewrite the outcome to refunded, and it MUST NOT be counted as retrievable.
- A later artifact restore MAY change `availability` to `available` without
  changing the paid identity, the request digest or the receipt-bound artifact
  hash.
- A refund MUST use a deterministic idempotency key derived from
  `(orderIdentity, refundEpoch)`, persisted in `refund_pending` **before** the
  transfer is broadcast. A retry MUST broadcast the persisted key, never a
  caller-generated replacement. `refunded` requires the provider's settlement
  confirmation; a broadcast-accepted transfer that is not settled stays
  `refund_pending`.

### 2.5 Acceptance criteria are committed before payment

The seller's hash proves the stored bytes are the bytes the seller published.
It does not prove the bytes satisfy the buyer's terms. Therefore:

- A buyer MAY commit `acceptanceCriteria` before payment: media type and a
  closed list of required JSON paths.
- The criteria digest is bound into the recovery record.
- The verifier checks the delivered JSON against those paths. An intact
  artifact missing a required path is **delivered but not conforming**; the
  record's "delivered" claim is rejected as evidence of conforming delivery.
- This is a mechanical conformance check, not a human acceptance verdict. A
  buyer-signed acceptance remains a separate optional record.

### 2.6 Leases and accounting

- A delivery lease MUST use a monotonically increasing `claimEpoch` and a
  heartbeat/renew operation. Commit MUST evaluate the epoch inside the same
  atomic compare-and-set that writes the terminal row and artifact pointer.
  A pre-read before the write is not fencing.
- A stale runner MUST NOT unlink a content-addressed artifact shared with a
  winning runner. Cleanup is by reference/age, or behind the same active-claim
  transaction.
- The published accounting denominator MUST be a **set identity**, not a sum:
  `delivered`, `refunded`, `pending` and `unknown` are mutually disjoint, and
  their union equals the verified paid-id set. Key the partition on the
  settlement reference plus event index, or on the purchase identity, and print
  which key was used. Equal totals can still double-count one paid id.

### 2.7 Three recovery properties are graded separately

1. **Recovered without a second settlement or execution.** Observable only
   across the pair of requests plus ledger evidence. A single response claiming
   it is not proof.
2. **Identifiable as a recovery.** A `servedFromRecord` marker. Advisory only;
   its presence is not proof of property 1 or 3.
3. **Settlement reference verifiable cold.** The citation resolves outside the
   seller's database: chain, transaction, event index, finalized height, payer
   and amount.

A marker beside a resolvable reference is evidence. A marker alone is the
seller asserting it did not settle twice, and the seller is the party the check
exists for.

### 2.8 Receiver-bound expectation is a fifth property

This profile checks the recovery record. It does not check whether the
delivered bytes and the producer match expectations the buyer held before
settlement. That fifth property, the split between pre-existing artifacts,
dynamic output and recovery, and the offline fixtures live in
[`x402-receiver-bound-expectation-v0.1.md`](x402-receiver-bound-expectation-v0.1.md).
There, a self-consistent substitution, a missing expectation and a
digest supplied only by a recovery response all fail closed. A seller
signature or a `delivered` state never substitutes for a receiver-held
expectation.

### 2.9 Pre-payment verification is an optional layer

This profile also does not decide whether any condition was checked before
payment. That question belongs to
[`x402-prepayment-boundary-v0.1.md`](x402-prepayment-boundary-v0.1.md): an
optional capability advertised with `required: false`, a buyer-owned trust
policy (`internal_policy` or `external_receipt` with an RFC 7638
`acceptedKeys` allowlist), and a receipt that attests only conditions
verified before payment. It names no provider, refuses receipt claims about
later fulfilment, and keeps the payment observation, agent self-report and
fulfilment evidence separate from the receipt. A valid pre-payment receipt
does not establish settlement or delivery in this profile.

### 2.10 Dispute scope evidence is a separate question

This profile also does not decide whether observed account debits stayed
inside a signed principal mandate. That question, the three separate per-debit
results (`purchase_matched`, `payee_matched` or `not_stated`, and an amount
grade with distinct under/equal/over values), mandate-fixed nonce attribution,
three-state verdicts with `also` limitations, signing-order grades and
resolver-computed deltas live in
[`x402-dispute-evidence-v0.1.md`](x402-dispute-evidence-v0.1.md). A delivery
recovery record, a guard's `allowed: true` or a listed received credit never
substitutes for a mandate-scope finding, and a missing block or non-mandate
debit never becomes an empty answer.

## 3. Record shape

```json
{
  "spec": "CG-X402-DR/1",
  "profile": "x402-delivery-recovery",
  "binding": {
    "merchantScope": "merchant.example",
    "paymentIdentifier": "purchase-4774",
    "credential": {
      "scheme": "exact",
      "network": "eip155:8453",
      "payer": "0x...",
      "digestAlgorithm": "eip712:TransferWithAuthorization",
      "credentialDigest": "sha256:..."
    },
    "requestDigest": "sha256:...",
    "acceptanceDigest": "sha256:..."
  },
  "settlement": {
    "chainId": "eip155:8453",
    "txHash": "0x...",
    "eventIndex": 1,
    "finalizedHeight": "77286493",
    "observedTipHeight": "77292690",
    "asset": "USDC",
    "payee": "0x...",
    "amountAtomic": "1000",
    "authorizationNonce": "0x..."
  },
  "outcome": {
    "state": "delivered",
    "committedAt": "2026-12-29T00:00:00.000Z",
    "artifact": {
      "sha256": "sha256:...",
      "bytes": 2048,
      "mediaType": "application/json",
      "availability": "available",
      "servedFromRecord": true
    },
    "refund": null
  },
  "signer": {
    "algorithm": "Ed25519",
    "keyId": "sha256:..."
  },
  "signature": "base64..."
}
```

## 4. Verification result

Each check returns `PASS`, `FAIL` or `NOT_RUN`. `NOT_RUN` is never a pass.

| Result | Meaning |
|---|---|
| `VERIFIED` | every check passed; signature verified; artifact bytes and settlement evidence were supplied |
| `PARTIAL` | no check failed, but at least one was not run (for example, no public key or no settlement evidence) |
| `REJECTED` | at least one check failed; `bindingField` names the first conflicting term |

A single record never returns property 1 as proven. It returns
`recoveredWithoutSecondSettlement: "NOT_PROVEN_BY_SINGLE_RECORD"` and
`acceptedByBuyer: "NOT_RECORDED"` unconditionally.

## 5. Error surface

The profile uses one conflict code with a typed field, because two status codes
for one state force clients to guess.

| Response | `bindingField` | Client action |
|---|---|---|
| `409 recovery_binding_mismatch` | `paymentIdentifier`, `credentialDigest`, `requestDigest`, `acceptanceDigest`, `settlementReference`, `refundIdempotencyKey` | Stop retrying the conflicting request; show the named field |
| `202 recovery_pending` | none | Retry the **same payment** after `Retry-After` |
| `404 recovery_not_found` | none | Opaque for unknown id and wrong owner; do not reveal which |
| `410 recovery_window_closed` | none | Do not re-charge; reconcile externally |
| `503 delivery_storage_failed` | none | Keep the order pending; retry or refund; never mark delivered |

`409 operation_in_flight` remains owned by the payment-attempt profile (#3848),
not by this one.

## 6. What this profile does not claim

- It is not a facilitator, ledger, wallet, HTTP server, artifact store or
  refund service.
- It does not verify a chain or a signature without caller-supplied evidence
  and keys.
- It does not decide whether work is good, and it does not turn `delivered`
  into `accepted`.
- It does not prove the absence of a second settlement from one response.
- It does not claim adoption, a live integration, an independent audit,
  funding or a partnership. `VERIFIED != SAFE`; `PASS != SAFE`.

## 7. Conformance

`node --test test/integrations/x402-delivery-recovery.test.mjs` currently runs
16 tests, including the 10 portable JSON vectors:

- canonicalization: key order, changed term, unpaired surrogate, unsafe integer;
- alias-versus-credential isolation;
- signed delivered record with artifact readback;
- reordered request accepted, changed request rejected with `requestDigest`;
- different credential rejected with `credentialDigest`;
- tampered bytes and byte-length drift rejected;
- intact JSON missing a pre-committed field rejected as non-conforming;
- delivered and refunded together rejected;
- finalized height above the observed tip rejected;
- deterministic refund key accepted, wrong epoch rejected;
- unsigned record is `PARTIAL`, wrong key is `REJECTED`;
- settlement evidence mismatch named;
- missing availability does not rewrite the outcome;
- partition set identity: balanced, missing, overlapping, duplicate and foreign.

The Python/Go/Rust ports can consume the same record shape. The fields are plain
JSON; JCS and Ed25519 are the only primitives. `x402-delivery-recovery-v0.1.json`
pins the portable JCS, request-digest, acceptance-digest, refund-key and
partition rows. Record-level rows are executable in the test file today; they
can move into the packet without changing the schema.
