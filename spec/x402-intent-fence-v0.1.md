# x402 cross-purchase intent fence — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-17
**Packet id:** `x402-intent-fence-v0.1` · **Spec id:** `CG-X402-INTENT-FENCE/1`
**Frozen bytes:** [`x402-intent-fence-v0.1.json`](x402-intent-fence-v0.1.json) — 5,096 bytes
**Digest:** `4fca9076f1b63d0f3540525769806b5132c8ebf6564eaf8f3f63cddb2dbe72cc`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. This is a **separate opt-in contract** for the cross-purchase intent
boundary named in [x402 #4198](https://github.com/x402-foundation/x402/issues/4198). It does
not edit `CG-X402-IDEM/1` and does not change what a purchase id means.

## The boundary this contract closes

`CG-X402-IDEM/1` keys a purchase by `(owner, purchaseId)`. A new purchase id over the same
logical intent is a separate purchase by design; using the offer fingerprint as the key
would merge two genuine purchases of the same resource. There is no global intent lock.

Some callers need a separate fence over `(owner, intentDigest)`: while an earlier purchase
id is unresolved, should a different purchase id over the same intent be allowed to enter
the signer? This contract answers that question without turning the fence key into a
purchase id and without merging the two purchases.

## Fence key and decisions

The fence key is `owner + intentDigest`. It is never accepted as a `purchaseId`. The fence
stores the holding `purchaseId` and returns one of four decisions:

| decision | meaning |
|---|---|
| `FENCE_OPENED` | no active fence for this owner and intent, or a released or expired fence is replaced; the new purchase may reserve and the fence points at it |
| `FENCE_SAME_PURCHASE` | the active fence points at the same `purchaseId`; the purchase gate decides pending, replay or mismatch as before |
| `FENCE_HELD` | a different `purchaseId` holds the fence while unresolved and inside `fenceRetentionSeconds`; the new purchase does not reserve and is not merged |
| `FENCE_RELEASED` | the holding purchase reached a terminal outcome; a later `purchaseId` over the same intent may reserve as a separate purchase |

## Its own retention rule

The fence has its own retention field, `fenceRetentionSeconds`:

- a fence opened at `openedAt` expires at `openedAt + fenceRetentionSeconds`;
- `fenceRetentionSeconds` must be a positive integer at least
  `max(reservationTtlSeconds + maxTimeoutSeconds, artifactRetentionSeconds)`;
- the floor is never silently inherited from artifact retention;
- a check never extends `retainedUntil`;
- expiry is not `refused` and not `no_record`: it returns `FENCE_OPENED` with
  `replacedExpiredPurchaseId`, so the new purchase id still reserves separately and the old
  purchase id keeps its own row.

## Composition with the purchase gate

`createFencedPurchaseGate({ gate, fence, authenticate })` wraps an existing `CG-X402-IDEM/1`
gate. It never changes a gate outcome:

- a held fence returns `INTENT_FENCE_HELD` before the gate is called and creates no gate row
  for the blocked purchase id;
- a new purchase id that fails to reserve releases its newly opened fence;
- `markSettled` returning `SETTLED` releases the fence;
- `attachArtifact` is delegated unchanged;
- without the wrapper, the purchase gate keeps its purchase-id-only boundary.

## Executable rules and checks

The executable form is [`packages/x402/intent-fence.mjs`](../packages/x402/intent-fence.mjs).
`node scripts/x402-intent-fence-sync.mjs` compares the packet's identity, decisions,
retention rule, rules and vector against that module and exits 1 on any disagreement.

The pre-registered run of the one case named in the thread is
[`scripts/x402-intent-fence-prereg.mjs`](../scripts/x402-intent-fence-prereg.mjs):

```
git checkout <commit>
node scripts/x402-intent-fence-prereg.mjs
```

It prints the commit, the single case result and a report SHA-256. The number is held apart
from the thread, as requested in the x402 #4198 comment.

## Claim boundary

A separate fence contract, its retention rule, its executable rules and one pre-registered
case only. No facilitator, signer, settlement implementation, conformance claim, interop
result, or statement about safety, correctness under adversarial load, or production
readiness. Passing a case is agreement with this packet, not a safety claim:
`VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file
before it was committed: 5,096 bytes and
`4fca9076f1b63d0f3540525769806b5132c8ebf6564eaf8f3f63cddb2dbe72cc` on node v24.22.1.
