# x402 idempotency reservation — v0.1

**Status:** `DRAFT_FOR_DISCUSSION` · **Packet:** `x402-idempotency-reservation-v0.1` · **Date:** 2026-12-16
**Context:** the concrete next step promised in the [x402 #4198](https://github.com/x402-foundation/x402/issues/4198) thread: the five design answers as a short normative paragraph, plus two reservation vectors (A10a/A10b) so the battery has a candidate with text behind it.

## 1. Claim boundary

This document fixes the wire name, the scope of the key, the enforcement points, the failure
semantics and the correlation rule for a payment idempotency key, and it carries two
reservation vectors. It is not a settlement implementation, a facilitator, a signer, or a
conformance claim. No interop result is reported here. `VERIFIED != SAFE` and `PASS != SAFE`.

## 2. Normative paragraph

1. **Transport.** The key travels in the `X-Idempotency-Key` header. The key is per attempt,
   not per offer, so it does not belong in the 402 body or in a payment-required extension
   where it would read as part of the terms a buyer accepts. The key MUST be covered by the
   signature over the intent; a facilitator MUST NOT dedupe on an unauthenticated field.
2. **Scope.** The key is a caller-generated per-purchase UUID bound to the verified payer.
   It is not a fingerprint of `resource + amount + payTo`: that is the offer identity, and
   using it as the key collides two genuine purchases of the same thing. A derived key that
   changes with spelling is worse than no key because it looks covered; a derived key that
   does not change is worse still because it merges two real purchases.
3. **Enforcement point.** Both, for different failures. The pre-sign reservation is
   client-side and MUST be atomic — two parallel signer calls in one process is the cheap
   case, two processes sharing one wallet is the real one — and no facilitator can fix it,
   because the second payment is already signed by the time the facilitator sees anything.
   Facilitator-side dedupe at `/settle` is then normative for replay: same key and same terms
   returns the stored settlement response verbatim, never re-executes.
4. **Failure semantics.** Same key + different terms is `409`, a conflict, not a replay.
   Same key + same terms is `200` with the stored receipt. Never a fresh `402` after a settle
   attempt: `402` says "pay", while an ambiguous settle is `503` with a machine-readable
   `settlement_unknown` and the broadcast hash when there is one.
5. **Correlation.** The key is a random per-purchase UUID. A reused key is a linkable
   identifier across purchases and across merchants, and anything derived from payer +
   resource is linkable by construction. Cheap to specify, expensive to retrofit.

## 3. Two reservation vectors

The vectors are committed as data in
[`x402-idempotency-reservation-v0.1.json`](x402-idempotency-reservation-v0.1.json) (6,020
bytes, digest `a3e0062c1fb2c68089ea4d0dcf43bcf491ba8a8cac1855a8431d46e730520d08`). Both
harnesses execute the same file: the Node runner (`scripts/x402-matrix-run.mjs`) and the
Python harness (`implementations/python/x402_idempotency.py`).

| vector | setup | expected |
|---|---|---|
| `A10a-same-key-same-terms` | reserve, attach artifact, settle receipt, then reserve again with the same key and the same terms | `RECEIPT_REPLAY` with the stored receipt and artifact; one reservation, one settlement |
| `A10b-same-key-different-terms` | reserve, attach artifact, then reserve again with the same key and a different intent digest | `INTENT_MISMATCH` carrying both digests, `artifact: null`, `replay: false`; no second artifact |

`node scripts/x402-idem-vectors.mjs` runs both harnesses on the vectors and checks the
digest, byte parity, the two expected outcomes, the normative text and the persistent store.
It exits 1 on any disagreement; `--vectors <path>` and `--spec <path>` point it at mutated
copies, which is how its negative controls prove each check bites.

## 4. Persistent store for testing

The purchase gate ships two stores. `createMemoryStore()` is in-process only and is not
cross-process coordination. `createSqliteIdemStore({ dbPath })` in
[`packages/x402/idempotency.mjs`](../packages/x402/idempotency.mjs) is the durable store for
the independent behavioral assessment: Node `node:sqlite`, WAL, `synchronous=FULL`, a
`PRIMARY KEY` on the row key, and a `save` on every state transition. Both stores also
expose `compareAndSet(key, expectedState, nextRow)`; the SQLite form is a conditional
`UPDATE ... WHERE row_key=? AND state=?`, so two connections cannot both win the same
`RESERVED -> SIGNED` or `SIGNED -> SETTLED` transition. It is durability and atomicity
evidence for the store boundary, not settlement finality and not a safety claim.

## 5. Run instructions (candidate)

Candidate: `CG-X402-IDEM/1` in `packages/x402/idempotency.mjs`, with the vectors in
`spec/x402-idempotency-reservation-v0.1.json` and the persistent store
`createSqliteIdemStore`.

- `node packages/x402/idempotency.mjs --self-check` — module self-check.
- `node scripts/x402-matrix-run.mjs --check` — Node leg of the 14-case matrix.
- `python3 implementations/python/x402_idempotency.py --matrix test/fixtures/x402/idempotency-matrix.json --check` — Python leg of the same matrix.
- `node scripts/x402-idem-vectors.mjs` — the two reservation vectors, byte parity, and the persistent store.
- `node --test test/integrations/x402-idempotency-parity.test.mjs test/integrations/x402-idempotency.test.mjs test/canonicalization/x402-idem-vectors.test.mjs` — the contract tests.

## 6. Executable mapping and the malformed-identifier closure

The paragraph in §2 has code behind it in [`packages/x402/idempotency.mjs`](../packages/x402/idempotency.mjs):
`httpStatusFor(code)` maps every CG-X402-IDEM/1 code to its HTTP answer, and no mapped code
returns `402`.

| CG-X402-IDEM/1 code | HTTP | body code |
|---|---|---|
| `REPLAY`, `RECEIPT_REPLAY` | 200 | `replay` (stored artifact or receipt) |
| `RESERVED`, `SIGNED`, `SETTLED`, `ACCEPTED` | 200 | first attempt accepted |
| `INTENT_MISMATCH` | 409 | `intent_mismatch` |
| `RECEIPT_CONFLICT` | 409 | `receipt_conflict` |
| `PENDING` | 503 | `settlement_pending` with `Retry-After: 1` |
| `UNKNOWN_RECONCILE_REQUIRED` | 503 | `settlement_unknown` |
| `MALFORMED_IDENTIFIER` | 400 | `malformed_identifier` |

The malformed-identifier fork is closed on the named-answer side: `classifyIdempotencyKey(value)`
returns `absent` when the header was not there (no dedupe attempted; the request proceeds
normally), `malformed_identifier` when the header was present but failed
`^[a-zA-Z0-9_-]{16,128}$`, and `ok` with the honored key otherwise. `malformed_identifier` is
never folded into `absent`. The alternative closure option from the thread — echo the honored
id on the first response — stays recorded as the backwards-compatible option, not silently
dropped.

What these establish: the documented state machine has one behavior across two runtimes and
two independently written implementations, the two reservation vectors resolve as stated, the
HTTP mapping answers 200/409/503 `settlement_unknown` and never 402, the malformed-id answer
is separate from `absent`, and the SQLite store persists across restart and across two
connections. What they do not establish: cross-process atomicity under adversarial load,
chain finality, signature validity, safety, compliance, compatibility or endorsement.
`VERIFIED != SAFE`, `PASS != SAFE`.

## 7. Original-case regression (pinned commit)

The narrow run promised in the thread lives in
[`scripts/x402-idem-regression.mjs`](../scripts/x402-idem-regression.mjs). It prints the
commit it ran on, refuses no case silently, and covers exactly the three original cases:

| original case | regression result | what it means |
|---|---|---|
| **Intent identity** — a new purchase ID for the same logical intent while an earlier operation is unresolved | same purchase ID + same intent while `RESERVED` returns `PENDING`; a new purchase ID + same intent returns `RESERVED` | purchase ID is the identity. A new purchase ID is a separate purchase by design; using the offer fingerprint as the key would merge two genuine purchases of the same resource. This is a stated boundary, not a hidden gap. |
| **Concurrent terminal transitions** — competing terminal writes on two connections | two SQLite connections racing `markSettled` yield one `SETTLED` and one `RECEIPT_CONFLICT`; racing `attachArtifact` yield one `SIGNED` and one `ARTIFACT_ALREADY_ATTACHED`; the stored row carries the winner | the transition is now a conditional write (`compareAndSet`), not a read-modify-write. A loser gets a named 409 conflict and cannot overwrite the winner. |
| **Retention expiry** — a fresh purchase ID for the same logical intent after the earlier record expires | the same purchase ID replays inside retention and returns `EXPIRED` after `retainedUntil`; a fresh purchase ID with the same intent returns `RESERVED` | retention expiry ends same-ID replay, not purchase identity. There is no global intent lock; a caller that needs one must keep a separate intent ledger with its own retention. |

Run it against the pinned commit with:

```
git checkout <commit>
node scripts/x402-idem-regression.mjs
```

The report names the commit, the three check results and a report SHA-256. The checks are
offline state-machine and SQLite-store evidence; they do not establish chain finality,
settlement safety, conformance or endorsement. `VERIFIED != SAFE`, `PASS != SAFE`.
