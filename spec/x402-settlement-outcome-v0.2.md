# x402 settlement outcome — packet v0.2 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-16
**Packet id:** `x402-settlement-outcome-v0.2` · **Supersedes:** `x402-settlement-outcome-v0.1`
**Frozen bytes:** [`x402-settlement-outcome-v0.2.json`](x402-settlement-outcome-v0.2.json) — 10,110 bytes
**Digest:** `d56aeab371ec47bafbc703941d4c71d7e9dd0d5b2aeecc5a19fb007f682c6250`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. The v0.1 packet and its digest are untouched; v0.2 is a new packet id
because the frozen v0.1 bytes do not change in place.

## What changed from v0.1

v0.2 keeps the three client-facing outcomes, the aliases, the forbidden pending name, the
four reconcile rules and the retention floor. It adds the two rows raised from a Hedera
mirror-node seat and answers the lookup question that came with them.

- **Indexer and mirror lag has its own name.** `indexer_lag` is a separate evidence kind, not
  folded into `lookup_failed`. `lookup_failed` means the lookup did not complete (transport
  error or error response). `indexer_lag` means the lookup answered but the index or mirror is
  behind consensus. Absence from an index that has not caught up is a lookup result, not an
  authoritative negative and not `no_record`; it resolves to `settlement_pending`.
- **`refused` needs a negative that is authoritative for the original operation.**
  `authoritative_negative` flips a pending claim to `refused` only when `matchesOriginal` and
  `authoritativeForOperation` are both true. A negative missing either flag stays
  `settlement_pending`, so a slow mirror cannot manufacture a refusal.
- **Pending across a restart of the seller, not only the facilitator.** `seller_restarted`
  with a chain-state receipt matched to the original reconcile key resolves to `settled` by
  replaying the original receipt; it carries `replay: "original_receipt"` and `rerun: false`.
  A seller restart whose chain lookup is not yet resolved (index lag or lookup failure) stays
  `settlement_pending` and is never refused as unknown.
- **Two more committed vectors.** `authoritative-negative-mirror-lag` and
  `pending-across-seller-restart` sit beside the v0.1 vector
  `settlement-pending-timeout-lookup-failure`. Every case runs through the rules module;
  `node scripts/x402-outcome-v0.2-sync.mjs` is 9/9, and the negative controls in
  `test/canonicalization/x402-outcome-v0.2-sync.test.mjs` prove that an indexer-lag flip to
  `refused` or `no_record`, a non-authoritative negative flipping to `refused`, and a
  seller-restart case that re-runs the job or refuses as unknown each turn the check red.

## What it names

- **`settled`** — the original operation executed, with a transaction reference anyone can
  re-derive from the rail.
- **`refused`** — evaluated and declined, with a named reason. Do not retry as-is.
- **`settlement_pending`** — the outcome is not known: facilitator unreachable, timeout,
  indexer lag, interrupted settle, or an unresolved seller restart. Pending is an ownership
  claim, not a terminal failure. `outcome_unknown` is the same state under another spelling;
  `invalid_transaction_state` is not used for it, because an agent branching on strings reads
  that name as terminal.

The reconcile rules are the v0.1 four: same intent + same terms returns the original result;
same intent + different terms is a named refusal; a failed lookup is `settlement_pending`,
never `no_record` or "not found"; only the original reconcile key resolves a pending claim.

The retention floor is `max(disputeWindowSeconds, refundWindowSeconds)`, never cache
convenience. Chain-state dedup has no TTL and outlives any dispute window by construction.

The terminal-resolution rows answer what evidence flips a pending claim: confirmed inclusion
with a matching receipt flips it to `settled`; an authoritative negative from the rail or PSP
for the original operation flips it to `refused`; a timeout, a failed lookup, indexer lag, or
unconfirmed inclusion leaves it pending; retention expiry yields `no_record`, a fact about the
store's memory, never "the operation never executed".

## Claim boundary

Outcome names, evidence kinds and the vectors that test them only. No implementation in this
packet, no conformance claim, no interop result, no statement about safety, correctness under
adversarial load, or production readiness. Passing a vector is agreement with this packet,
not a safety claim: `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 10,110 bytes and
`d56aeab371ec47bafbc703941d4c71d7e9dd0d5b2aeecc5a19fb007f682c6250` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.2.mjs`](x402-settlement-outcome-v0.2.mjs). The packet's
vocabulary, evidence kinds, reconcile rules, retention floor, terminal-resolution rows and
vectors are compared against that module by `node scripts/x402-outcome-v0.2-sync.mjs`, which
exits 1 on any disagreement. The outcome names are also checked against the reconciliation
contract (`packages/x402/reconciliation.mjs`) and the frozen interop packet
(`x402-interop-observability-v0.1.json`), so the three vocabularies cannot drift apart
silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
