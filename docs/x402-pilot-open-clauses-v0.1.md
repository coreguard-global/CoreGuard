# x402 joint pilot — open clauses on failed creation and failed settlement (v0.1)

**Status:** `OPEN_FOR_WRITTEN_AGREEMENT` · **Date:** 2026-12-22
**Thread:** x402 #4198, Boundra row-count comment #7913365674 (2026-12-21)
**Companions:** `docs/x402-pilot-five-row-counts-coreguard.json`, `docs/x402-pilot-five-row-counts-boundra.json`, `scripts/x402-one-purchase-one-permit.mjs` (pinned `83d20d31e8d76fdb9fbf7c314d0917fa8f0694d7`)

Boundra raised two clauses in their 2026-12-21 row-count comment. This note records
both sides' published behavior as of the pins below and proposes a written
resolution, so the differences stay findings instead of being edited into matching
passes. It changes no frozen result.

## Clause A — signed row, failed mock settlement

| Side | Pin | Published behavior |
|---|---|---|
| Boundra | `62e63c515e8183cb06814d512a299b8b7f762999` (v0.4.5) | RELEASES the reservation without fabricating settlement |
| CoreGuard | `83d20d31e8d76fdb9fbf7c314d0917fa8f0694d7` | Row stays `SIGNED`; a same-key retry is `REPLAY` (HTTP 200) with the original artifact, zero new signer calls and zero new paid-shaped requests; no receipt is fabricated |

**CoreGuard behavior in detail.** `scripts/x402-one-purchase-one-permit.mjs` (finding
F1, `F1-signed-failed-settlement-retained`) reserves, attaches a mock artifact
(`SIGNED`), then simulates a settlement that fails before `markSettled` is called.
The row stays `SIGNED`, `receipt` is null, a same-key retry returns `REPLAY` with the
original artifact, and the gate row is not released.

**Why CoreGuard keeps `SIGNED`.** After a signature exists, releasing the reservation
reopens the signing window while a live authorization may still settle. The unresolved
signed outcome is a reconciliation problem (#4094), not a release. Releasing a `SIGNED`
row would also let the next caller open a fresh signing window on the same purchase
while the earlier signed artifact has no recorded outcome.

**Proposed resolution.** Record this as a side-specific finding. In the comparison
table it gets its own line: `failed settlement after signing — side-specific behavior`,
with both outcomes quoted and no pass/fail collapsed into one verdict. Neither side
edits its behavior to match the other for the five-row pilot. If a joint pilot later
needs one shared rule for signed failed settlement, that is a new packet and a
reconciliation design, not a pilot edit.

## Clause B — unsigned creation failure

| Side | Pin | Published behavior |
|---|---|---|
| Boundra | `62e63c515e8183cb06814d512a299b8b7f762999` (v0.4.5) | RELEASES immediately |
| CoreGuard | `83d20d31e8d76fdb9fbf7c314d0917fa8f0694d7` | Releases by TTL; there is no explicit immediate release transition |

**CoreGuard behavior in detail.** `scripts/x402-one-purchase-one-permit.mjs` (finding
F2, `F2-unsigned-creation-failure-lapses-at-ttl`):

- A pre-gate validation failure (`INVALID_INTENT_DIGEST`) reserves nothing.
- A signer creation failure after `reserve` leaves one unsigned `RESERVED` row: no
  artifact, no signature, zero signer calls, zero paid-shaped requests.
- A same-key duplicate while the signing window is open returns `PENDING` (HTTP 503
  `settlement_pending`), not `REPLAY`.
- At `expiresAt` (reservation TTL 90 in the harness configuration; the probe advances
  the fixed logical clock to 1090) a same-key reserve returns `RESERVATION_LAPSED`
  (HTTP 409 `reservation_lapsed`). A late `attachArtifact` returns
  `RESERVATION_EXPIRED`; `markSettled` returns `NOT_SIGNED`; no receipt exists.

**Why CoreGuard uses TTL.** The `CG-X402-IDEM/1` state machine has no explicit release
write path: `RESERVED`, `SIGNED` and `SETTLED` are the only stored states, and
`PENDING` / `RESERVATION_LAPSED` are read views of the same unsigned row before and
after `expiresAt`. No signature exists in this clause, so no signing window is open;
the TTL bounds how long the purchase id is held while keeping one lifecycle and one
expiry boundary shared with the signature window.

**Proposed resolution — two options for Boundra to choose:**

1. **Keep both behaviors as findings for the five-row pilot.** Creation failure and
   failed mock settlement are explicitly outside the five pass/fail rows; F1 and F2
   are already recorded that way. No semantic change is needed, and the comparison
   table lists each side's release rule with timestamps.
2. **Agree one shared rule for unsigned failures.** If the joint pilot needs immediate
   release when no signature exists, we agree the rule in writing first. CoreGuard
   would add an explicit release-unsigned transition under a new packet id (v0.2),
   with tests that prove the release cannot touch `SIGNED` or `SETTLED` rows. It would
   not be changed silently inside the frozen `v0.1` packet.

## Open questions for Boundra

1. **Semantic recount of the Boundra counts file.** May we have the 37-attempt record
   pack (or its path at `62e63c5`) and the recount rule, so CoreGuard can run a
   semantic recount and reply field by field? A counts file alone supports shape
   validation only, as the `signerPermits: 2` mutation showed.
2. **Clause A.** Do you agree to record it as a side-specific finding with both
   behaviors quoted?
3. **Clause B.** Option 1 (keep as findings) or option 2 (agree a shared unsigned-release
   rule and land it under a new packet id)?

## Validation boundary

The schema validator is shape-only unless run with `--recount <pack.json> <counts.json>`
against a matching CoreGuard evidence pack. It never changes a pack and never edits
pilot results. All signer, request and settlement behavior discussed here is local
mock instrumentation: no real signature, settlement, funds, chain, HTTP server,
facilitator or gateway result. No committed pilot, design partnership, funding or
production-security claim. `VERIFIED != SAFE`, `PASS != SAFE`.
