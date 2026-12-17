# CG-X402-IDEM/1 — second harness and cross-language matrix

This document records the second harness shape promised in the x402 #4198 thread: the same scenario matrix is executed by two independent implementations and the results must be byte-identical. It is a control against semantic drift, not a new product surface.

## The two harnesses

- Node: `scripts/x402-matrix-run.mjs` drives `packages/x402/idempotency.mjs`.
- Python: `implementations/python/x402_idempotency.py` drives a stdlib-only port of the same module.

Both read the identical document at `test/fixtures/x402/idempotency-matrix.json`. Neither opens a socket, signs anything, settles anything, or reads a key. The store and the clock are injected; the in-process store is labelled as in-process only. A cross-process deployment must inject an atomic insert-if-absent store. `VERIFIED ≠ SAFE` applies unchanged: the matrix constrains who may enter the signer and what a duplicate receives, and says nothing about the safety, finality or value of the purchase.

## The matrix

Fourteen named cases are pinned in the fixture: first reserve; seven duplicates waiting in `PENDING`; duplicate → artifact → replay of the original; authenticated owner only; explicit intent mismatch with both digests; distinct owners as distinct purchases; opaque conflict on a purchase-id-only store; construction failure when the reservation TTL is shorter than the scheme timeout; retention outliving the reservation; late attach refused; the lapsed-reservation read/write boundary found in review; receipt replay after settlement; facilitator dedup gated on the verified payer; and the purchase-id-only lookup shape under a lapsed window — opaque cross-owner conflict and the same read/write agreement in the deployment that has no owner in its key.

Every case carries a pinned `expect` array of normalized results. Normalization keeps only comparable fields — `code`, `state`, TTLs, `replay`, artifact/receipt ids and payer-visible digests — and reduces artifacts and receipts to their ids. Both runners print one canonical JSON line with sorted keys, so the comparison is byte-level rather than "looks the same".

At the pinned commit the two outputs are identical across 12,705 bytes and 14 cases, including `RESERVATION_LAPSED`, `RESERVATION_EXPIRED`, `OWNER_CONFLICT`, `RECEIPT_REPLAY` and `PAYER_CONFLICT`.

## What the purchase-id-only shape cannot reach

The two purchase-id-only cases are `unscoped-store-is-opaque` and
`purchase-id-only-lapsed-window`. They pin the two answers that matter there:
a cross-owner lookup returns `OWNER_CONFLICT` with `state`, `expiresAt`,
`retainedUntil`, `storedIntentDigest`, `incomingIntentDigest`, `artifact` and
`receipt` all null; a lapsed read by the owning caller returns
`RESERVATION_LAPSED` with `replay: false`, `artifact: null`, `expiresAt: 1010`
and `retainedUntil: 1030`, and a late attach at the same instant returns
`RESERVATION_EXPIRED`. The read and the closed write window agree.

Three expectations from the owner-scoped matrix are structurally unreachable in
this shape, and the matrix does not pretend otherwise:

- **`distinct-owners-are-distinct-purchases` cannot happen.** The store holds one
  row per purchase id, so the second authenticated owner hits the first owner's
  row and gets an opaque `OWNER_CONFLICT`. There is no second `RESERVED` row to
  observe, and no tenant-B reservation.
- **A cross-owner `INTENT_MISMATCH` cannot be observed.** The owner gate runs
  before the digest comparison, so a different owner never learns whether the
  intent changed. The detailed mismatch remains reachable only to the owner who
  created the row.
- **A cross-owner `REPLAY` or `RECEIPT_REPLAY` cannot be observed.** Returning
  the original artifact or receipt to a different owner would turn the gate into
  a cross-tenant oracle, so that path returns the opaque conflict with both
  fields null.

What remains reachable is the part the shape exists for: duplicate handling for
the same owner, the lapsed read, the closed write window, retention, settlement
replay, and the opaque cross-owner answer.

Two precision notes belong with the matrix, because the spec text outlives the code. `PENDING` and `RESERVATION_LAPSED` are read views of one `RESERVED` row, before and after its expiry; the store holds `RESERVED`, `SIGNED` and `SETTLED` only. And the opaque conflict is a response-shape guarantee produced after the same lookups as the detailed path — constant-time behavior is a deployment property recorded as an implementation note, not a claim a conformance test can read off a response.

## Reservation vectors and the persistent store

The concrete next step promised in the thread is committed beside the matrix:
[`spec/x402-idempotency-reservation-v0.1.md`](../spec/x402-idempotency-reservation-v0.1.md) carries the five design answers as one normative paragraph, and [`spec/x402-idempotency-reservation-v0.1.json`](../spec/x402-idempotency-reservation-v0.1.json) carries two reservation vectors — `A10a-same-key-same-terms` (replay the stored receipt) and `A10b-same-key-different-terms` (named conflict, no replay) — that both harnesses execute.

For the independent behavioral assessment, `createSqliteIdemStore({ dbPath })` in `packages/x402/idempotency.mjs` is the persistent store: Node `node:sqlite`, WAL, `synchronous=FULL`, `PRIMARY KEY` on the row key, a `save` on every state transition, and a `compareAndSet` conditional update so two connections cannot both win the same `RESERVED -> SIGNED` or `SIGNED -> SETTLED` transition. `scripts/x402-idem-vectors.mjs` checks the vectors' digest, both harnesses, byte parity, the two outcomes, the normative text and the store, including a restart and a two-process race on one DB file. `scripts/x402-idem-regression.mjs` runs the three original #4198 cases on the pinned commit: intent identity, concurrent terminal transitions (one `SETTLED` plus one `RECEIPT_CONFLICT`, one `SIGNED` plus one `ARTIFACT_ALREADY_ATTACHED`), and retention expiry. It is durability and atomicity evidence for the store boundary, not settlement finality and not a safety claim.

## Commands

- `npm run x402:matrix` — Node leg, verifies the pinned expectations.
- `npm run x402:matrix:python` — Python leg, verifies the same pinned expectations.
- `npm run x402:matrix:unit` — six Python unit tests, including digest parity with the Node canonical encoding and the competing-receipt conflict.
- `node scripts/x402-idem-regression.mjs` — the three original #4198 cases on the pinned commit, printing the commit and report SHA-256.
- `npm run x402:vectors` — the two reservation vectors, byte parity, the normative text and the persistent store.
- `node --test test/integrations/x402-idempotency-parity.test.mjs` — runs both legs, compares their stdout byte for byte, runs the Python unit tests, and executes a negative control.
- `node --test test/canonicalization/x402-idem-vectors.test.mjs` — the vectors contract plus negative controls and a two-process SQLite race.

The negative control copies the fixture to a temporary path, changes the lapsed-window expectation from `RESERVATION_LAPSED` back to `PENDING` — the exact bug the reviewer reproduced — and requires both runners to fail with `MATRIX DRIFT`. A matrix that cannot fail proves nothing; this one is checked for that.

## What parity does and does not establish

It establishes that the documented state machine has one behavior across two runtimes and two independently written implementations, and that the reviewer's edge is locked in both. It does not establish cross-process atomicity, chain finality, signature validity, safety, compliance, compatibility or endorsement. Those remain outside this module's boundary and are not claimed here.

No new MCP tool or skill is exposed by this harness, and nothing here is published to npm or any registry.
