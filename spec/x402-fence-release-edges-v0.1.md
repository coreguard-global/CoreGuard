# x402 fence-release edges — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-20
**Packet id:** `x402-fence-release-edges-v0.1` · **Spec id:** `CG-X402-FENCE-RELEASE/1`
**Frozen bytes:** [`x402-fence-release-edges-v0.1.json`](x402-fence-release-edges-v0.1.json) — 9,074 bytes
**Digest:** `a03824e87569965491e3a3a874dd5c239252e319250183be4f390b599b0b4185`

This packet is **separate coverage** in the `CG-X402-FENCE-RELEASE/1` family. It does not edit
`x402-intent-fence-v0.1`, `x402-identical-offer-v0.1`,
`x402-fence-release-boundary-v0.1`, `x402-two-authorities-v0.1` or the verdict and scope of
Argus seal `0040`. It keeps the fixed clock and parameters of the boundary packet so results
stay comparable.

## The four frozen cases

| Case | Setup | Expected |
|---|---|---|
| `foreign-or-wrong-holder-release` | Active fence held by A; release calls with wrong purchase id, wrong owner, wrong intent; fresh purchase id over the same owner and intent | All three release calls fail closed; fence stays held by A with the same `retainedUntil`; one gate row; A's row unchanged; fresh id is held with `INTENT_FENCE_HELD` |
| `late-settle-after-expiry` | A reserves, attaches (`SIGNED`) at `t=1000`; fresh B takes the fence at expiry `t=1200`; A settles at `t=1201`; third id tries; late release naming A tries | A's row becomes `SETTLED` with its receipt; fence stays `OPEN` on B; third id is held by B; late release naming A returns `FENCE_NOT_HOLDER` and does not clear B's fence |
| `new-opened-fence-reserve-fails` | A settles and releases at `t=1000`; B is seeded in the gate; at `t=1001` B opens a new fence but gate reserve returns `PENDING`; next fresh C tries | Newly opened fence for B is `RELEASED`, not left held; no new gate row for B; A's row stays `SETTLED`; C opens and reserves normally |
| `independent-fences-other-owner-or-intent` | While A is unresolved over `(buyer-A, intent 1)`, buyer-B reserves the same intent and buyer-A reserves intent 2; A then settles | All three reserve under separate fences; three fence rows; settling A releases only A's fence; the other two stay `OPEN` |

The controls prove the release paths are scoped: a wrong key cannot clear a live fence, a late
settlement cannot clear a newer holder, a failed reserve cannot leave its opener holding the
fence, and one owner or intent cannot release another's fence.

## What is frozen

- the four case ids, purchase ids, parameters and every expected observation;
- the clock (`1000`, with `1001`, `1200` and `1201` where named), owner, two intents, timeout
  `60`, reservation TTL `90`, artifact retention `150`, fence retention `200`;
- the claim boundary and the pins on the earlier packets.

A change to any of these needs a new packet id and a new digest.

## Commands

```text
node scripts/x402-fence-release-edges-prereg.mjs
python3 implementations/python/x402_fence_release_edges_prereg.py
node scripts/x402-fence-release-edges-sync.mjs
```

Both runners re-derive the packet digest and refuse to run if it moved. The sync guard checks
the digest, shape, the three earlier packet pins, two byte-identical Node runs, and byte-identical
Node and Python reports over all four cases.

## Claim boundary

Four pre-registered in-process cases only. No network, no keys, no settlement, no signer, no
facilitator, no conformance claim, and no statement about safety, correctness under adversarial
load or production readiness. Passing is agreement with this frozen packet, not a safety claim:
`VERIFIED != SAFE` and `PASS != SAFE`.
