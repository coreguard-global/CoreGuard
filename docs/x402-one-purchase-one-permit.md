# One purchase, one signing permit — five-row pilot matrix on CG-X402-IDEM/1

This document records CoreGuard's offline reference run of the five pass/fail rows
in the gateway pilot proposal posted by `gobeyondfj-cmd` (Boundra Guard) to
`hwcho310` (Reciprocal Ruler) in
[x402 #4198, comment 7889021113](https://github.com/x402-foundation/x402/issues/4198#issuecomment-7889021113).

What this is: an executable answer to the proposal's question using the
`CG-X402-IDEM/1` purchase gate (`packages/x402/idempotency.mjs`) with its SQLite
store and its HTTP mapping, plus two controls and two findings recorded apart
from the five rows.

What this is not: a joint result with Boundra Guard or Reciprocal Ruler, an
integration, a gateway, a signer, a facilitator, a settlement, or a production
security claim. The signer and the settlement are deterministic local stubs.
Records are unsigned. `VERIFIED != SAFE` and `PASS != SAFE`.

## Files

- `scripts/x402-one-purchase-one-permit.mjs` — the harness. Rows 1-5, two
  controls, two findings, evidence pack writer, and the `--worker` mode used
  for the 32-process race. Exit 0 only when every row and control passes and
  the stdlib verifier accepts the written pack.
- `scripts/x402-pilot-verify.py` — stdlib-only verifier; copied into every
  written pack as `verify_pack.py`.
- `test/integrations/x402-one-purchase-one-permit.test.mjs` — runs the harness
  and the verifier, then four negative controls (stale manifest, resealed
  tampered count, edited intent without a re-derived digest, wrong purchase ID).

## The five rows

| Row | Proposal row | CG-X402-IDEM/1 answer | Signer / paid-shaped requests |
|---|---|---|---|
| 1 | First create | `RESERVED` (HTTP 200, `reserved`), one row | 1 / 1 |
| 2 | 32 concurrent same-key, same-intent attempts | one `RESERVED`; the other 31 are `PENDING` or `REPLAY`; one row, `SIGNED` after the winner attaches its artifact | 1 / 1 |
| 3 | Same key after mock settlement | `RECEIPT_REPLAY` (HTTP 200, `replay`), the stored mock receipt is returned with its original `transaction` reference | 0 / 0 |
| 4 | Same key with changed amount or resource identity | two probes (`changed-amount`, `changed-resource`) each return `INTENT_MISMATCH` (HTTP 409, `intent_mismatch`) with both digests; no row created, row stays `SETTLED` | 0 / 0 |
| 5 | Fresh ID for a deliberate second purchase | `RESERVED` (HTTP 200, `reserved`), its own row, never merged into the earlier purchase | 1 / 1 |

Row 2 is a real cross-process race: 32 separate Node processes behind one start
barrier, one SQLite database file, each process calling `reserve` once; the one
process that receives `RESERVED` calls the mock signer once and attaches the
artifact. The split between `PENDING` and `REPLAY` losers depends on timing and
is recorded as observed; the pinned invariants are the counts (32 attempts, one
`RESERVED`, one signer call, one paid-shaped request, one row).

The proposal's `REPLAY` for row 3 is `RECEIPT_REPLAY` in this gate because the
row is `SETTLED`; it carries `replay: true` and the stored receipt, and creates
no signature. The proposal's `CONFLICT` for row 4 is `INTENT_MISMATCH`, mapped
to HTTP 409 by `httpStatusFor`.

## Controls

- `unauthenticated-cannot-enter`: an asserted owner or payer on the request
  context is ignored. Without a valid token the answer is `UNAUTHENTICATED`
  (HTTP 401), with no signature, no paid-shaped request and no row.
- `verified-payer-scopes-the-key`: the key is `(verified payer, purchase ID)`.
  A second verified payer using the same purchase ID gets a separate
  reservation and row; the first payer's settled row is untouched.

## Findings (recorded, not edited into passes)

- **F1 — signed row, failed mock settlement.** When the mock settlement fails
  after a signature exists, the row stays `SIGNED`. A same-key retry is
  `REPLAY` with the original artifact and no new signature; no receipt is
  fabricated. The gate does not release a signed row: releasing it would reopen
  the signing window while a live authorization exists. The unresolved signed
  outcome belongs to reconciliation (#4094), outside the pilot's scope.
- **F2 — unsigned creation failure.** Pre-gate validation failures reserve
  nothing (`INVALID_INTENT_DIGEST`, HTTP 400). When signer creation throws, no
  signature exists: the row stays `RESERVED`, a duplicate is `PENDING` until
  `expiresAt`, then `RESERVATION_LAPSED`; late attach is `RESERVATION_EXPIRED`;
  `markSettled` without an artifact is `NOT_SIGNED`. No settlement is
  fabricated. Release here is TTL-based; `CG-X402-IDEM/1` has no immediate
  explicit release call. If the pilot requires one for unsigned failures, it is
  an extension to agree, not a property claimed here.

Both findings follow the proposal's own rule: a semantic disagreement is
recorded as a finding, not edited into a pass. The verifier checks that both
findings are present and that their recorded observations match the gate's
actual answers; it does not count them as rows.

## Evidence pack and verification

The harness writes a new directory containing exactly `pack.json`,
`verify_pack.py` and `manifest.sha256`. `manifest.sha256` is the usual
`sha256sum` format with the two files; the external anchor is the commit and
the pack hash posted in the thread.

The verifier re-checks, fail closed: the exact file set, every manifest hash,
the schema and summary, every intent digest from canonical JSON, every record
digest from canonical JSON without the digest field, the pinned purchase IDs
and mock transaction reference, the verifier's own pin, and every row, control
and finding invariant. A changed count, a swapped digest, a renamed purchase ID
or a stale manifest exits 1 even when the manifest itself was recomputed.

Reproduce on a clean checkout:

```text
git clone https://github.com/coreguard-global/CoreGuard
cd CoreGuard
git checkout <commit>
node scripts/x402-one-purchase-one-permit.mjs --out /tmp/cg-x402-pilot-pack
python3 /tmp/cg-x402-pilot-pack/verify_pack.py
```

The focused test suite is:

```text
node --test test/integrations/x402-one-purchase-one-permit.test.mjs
```

The pack verifier proves internal consistency of the pack. It does not prove
that the run happened, that a signer or settlement exists, or anything about
safety, finality, conformance or production readiness.

## Related evidence in the same thread

- The `CG-X402-INTENT-FENCE/1` contract and the fenced wrapper are the opt-in
  addition for a second purchase ID over the same intent while an earlier
  purchase is unresolved (`spec/x402-intent-fence-v0.1.md`). Row 5 above is the
  gate-only case after the earlier purchase is terminal; with the fence
  composed and the earlier purchase unresolved, a fresh ID is held with
  `INTENT_FENCE_HELD`.
- `igor-vii`'s Argus pack `0040-coreguard-fence-identical-offer-race`
  (`argus-seal-0040`) is the independent sealed in-process battery against the
  fenced wrapper at CoreGuard pin `3bc6e2af1f5fde342fc410e8985fac9de8c7a51e`.
  This pack is the offline cross-process companion for the proposal's five
  rows; neither one is a safety claim.
