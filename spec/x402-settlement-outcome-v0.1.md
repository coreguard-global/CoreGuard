# x402 settlement outcome — packet v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-16
**Packet id:** `x402-settlement-outcome-v0.1`
**Frozen bytes:** [`x402-settlement-outcome-v0.1.json`](x402-settlement-outcome-v0.1.json) — 4,586 bytes
**Digest:** `1842671881933d584b14dcfe7b1f0e2aaed8390a6cef076724868cb8e1af42af`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. Landing it here gives the packet a commit pin instead of a comment id.

## What is frozen

The three client-facing outcome names, the reconcile rules, the retention floor rule, the
terminal-resolution rows and the pending vector. Nothing else. A change to any of them is a
new packet id and a new digest, so a reviewer can tell "the packet moved" from "my copy
drifted".

## What it names

- **`settled`** — the original operation executed, with a transaction reference anyone can
  re-derive from the rail.
- **`refused`** — evaluated and declined, with a named reason. Do not retry as-is.
- **`settlement_pending`** — the outcome is not known: facilitator unreachable, timeout, or
  interrupted settle. Pending is an ownership claim, not a terminal failure. `outcome_unknown`
  is the same state under another spelling; `invalid_transaction_state` is not used for it,
  because an agent branching on strings reads that name as terminal.

The reconcile rules: same intent + same terms returns the original result; same intent +
different terms is a named refusal; a failed lookup is `settlement_pending`, never `no_record`
or "not found"; only the original reconcile key resolves a pending claim.

The retention floor is `max(disputeWindowSeconds, refundWindowSeconds)`, never cache
convenience. Chain-state dedup has no TTL and outlives any dispute window by construction.

The terminal-resolution rows answer what evidence flips a pending claim: confirmed inclusion
with a matching receipt flips it to `settled`; an authoritative negative from the rail or PSP
for the original operation flips it to `refused`; a timeout, a failed lookup or unconfirmed
inclusion leaves it pending; retention expiry yields `no_record`, a fact about the store's
memory, never "the operation never executed".

The committed `vectors` array carries one pending vector,
`settlement-pending-timeout-lookup-failure`: a `timeout` case and a `lookup_failed` case, both
expected to resolve to `settlement_pending` and never to a terminal outcome.
`node scripts/x402-outcome-sync.mjs` runs each case through the rules module and fails if
either flips. The digest moved from `63a3cd8b0f3c0888e6c807ef7ac0a22ae10df9a6c9fbff95d31f541138ca868a`
(3,993 bytes) when the vector was added; the outcome names, reconcile rules and
terminal-resolution rows did not change.

## Claim boundary

Outcome names and the evidence that resolves them only. No implementation in this packet, no
conformance claim, no interop result, no statement about safety, correctness under adversarial
load, or production readiness. `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 4,586 bytes and
`1842671881933d584b14dcfe7b1f0e2aaed8390a6cef076724868cb8e1af42af` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.1.mjs`](x402-settlement-outcome-v0.1.mjs). The packet's vocabulary,
reconcile rules, retention floor, terminal-resolution rows and pending vector are compared against that module
by `node scripts/x402-outcome-sync.mjs`, which exits 1 on any disagreement. The outcome names
are also checked against the reconciliation contract (`packages/x402/reconciliation.mjs`) and
the frozen interop packet (`x402-interop-observability-v0.1.json`), so the three vocabularies
cannot drift apart silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
