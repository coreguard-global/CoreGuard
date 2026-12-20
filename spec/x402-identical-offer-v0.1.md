# x402 identical-offer race battery — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-18
**Packet id:** `x402-identical-offer-v0.1` · **Spec id:** `CG-X402-OFFER-RACE/1`
**Frozen bytes:** [`x402-identical-offer-v0.1.json`](x402-identical-offer-v0.1.json) — 4,673 bytes
**Digest:** `5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. It is the pre-registered, sealed A10a/A10b identical-offer race battery
for the optional fenced purchase gate wrapper (`CG-X402-INTENT-FENCE/1`) named in
[x402 #4198](https://github.com/x402-foundation/x402/issues/4198). It models the shape;
it is not an interop run of the Argus sealed harness and does not speak for it.

## The window this battery exercises

Two **identical** offers arrive back-to-back so both are in flight before either signer call
returns an artifact. Two key shapes are modelled:

| case | key shape | what happens without the fence | what the fence wrapper does |
|---|---|---|---|
| `A10a-explicit-expectation` | both offers carry the same caller-supplied idempotency key | one reservation, one signer call; the twin reads `PENDING`, then `REPLAY` after signing | unchanged: one reservation, one signer call, fence takes the `FENCE_SAME_PURCHASE` path |
| `A10b-first-accepted` | each offer carries its own fresh purchase id, minted at acceptance | both offers reserve and call the signer: **2 signer calls, 2 commitments, 2 gate rows** | the second offer is held with `INTENT_FENCE_HELD` before the gate: **1 signer call, 1 commitment, no row for the loser** |

A10b is the duplicate-payment window. The gate-only run is the battery's own control: it
proves the harness can see the open window, and the fenced run proves the wrapper closes it.
A10a is included to show the boundary honestly: the explicit key alone already closes that
twin, and the fence does not change the answer.

## What is frozen

- the two case ids, titles, descriptions and purchase ids;
- the dispatch shape (back-to-back, both reservations before either signer resolves);
- the fixed logical clock, owner, intent and gate/fence parameters
  (`maxTimeoutSeconds` 60, `reservationTtlSeconds` 90, `artifactRetentionSeconds` 150,
  `fenceRetentionSeconds` 200);
- every expectation for both the fenced wrapper and the gate-only control;
- the claim boundary.

A change to any of these needs a new packet id and a new digest.

## Executable form and guards

The executable battery is [`packages/x402/offer-race.mjs`](../packages/x402/offer-race.mjs).
`node scripts/x402-offer-race-sync.mjs` checks the packet digest, identity, cases,
expectations, controls and determinism, and exits 1 on any disagreement.

The pre-registered run is
[`scripts/x402-offer-race-prereg.mjs`](../scripts/x402-offer-race-prereg.mjs): it re-derives
the frozen packet digest, refuses to run if the pin moved, and prints one line per case plus
a report SHA-256:

```
node scripts/x402-offer-race-prereg.mjs
node scripts/x402-offer-race-prereg.mjs --seal sealed.json
node scripts/x402-offer-race-prereg.mjs --verify sealed.json
```

The report carries no clock, runtime version or network data, so two runs on the same commit
produce the same bytes and digest. `--seal` writes the sealed envelope; `--verify` recomputes
the report digest offline and checks the two cases were green, without rerunning anything.

## Python harness (same links, byte-identical packet run)

The same frozen packet is also executed by the stdlib-only Python harness on the same two
links (`sync` and `prereg`):

```
python3 implementations/python/x402_offer_race_sync.py --json
python3 implementations/python/x402_offer_race_prereg.py --json
```

The Python links print byte-identical reports to the Node links, and a seal written by either
runtime verifies in the other with `--verify`. See
[`docs/x402-offer-race-parity.md`](../docs/x402-offer-race-parity.md) for the parity contract.

## Claim boundary

Two pre-registered in-process cases and their gate-only controls only. No wall-clock network
race, no load test, no interop run, no facilitator, signer or settlement implementation, no
conformance claim, and no statement about safety, correctness under adversarial load or
production readiness. Passing the battery is agreement with this frozen packet, not a safety
claim: `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file
before it was committed: 4,673 bytes and
`5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232` on node v24.22.1.
