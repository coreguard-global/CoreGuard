# x402 fence-release boundary — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-20
**Packet id:** `x402-fence-release-boundary-v0.1` · **Spec id:** `CG-X402-FENCE-RELEASE/1`
**Frozen bytes:** [`x402-fence-release-boundary-v0.1.json`](x402-fence-release-boundary-v0.1.json) — 5,508 bytes
**Digest:** `81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e`

This packet is **separate coverage**. It does not edit `x402-intent-fence-v0.1`,
`x402-identical-offer-v0.1` or the verdict and scope of Argus seal `0040`. It freezes the
other side of the boundary named in [x402 #4198](https://github.com/x402-foundation/x402/issues/4198):
what happens to a fresh purchase id over the same owner and intent at the two documented
exits from the cross-purchase fence.

## The three frozen cases

| Case | Setup | Expected |
|---|---|---|
| `fresh-id-after-terminal-release` | Earlier purchase reserves, attaches and settles at `t=1000`; the fence is released; a fresh purchase id reserves at `t=1000` | Fence `RELEASED`; fresh purchase `RESERVED`; two gate rows; earlier row stays `SETTLED` with its receipt; fresh row is own `RESERVED` row |
| `fresh-id-held-without-release` (control) | Earlier purchase reserves at `t=1000`, no release; fresh purchase id at `t=1000` | `INTENT_FENCE_HELD`; held by the earlier purchase; one gate row; no row for the fresh id |
| `fresh-id-after-fence-expiry-signed-unsettled` | Earlier purchase reserves and attaches (`SIGNED`, not settled) at `t=1000`; fresh id at `t=1199` and `t=1200` | Held at `1199`; at `1200` fence is expired and fresh id reserves separately; earlier `SIGNED` row keeps its artifact; fence points at the fresh id with `retainedUntil` `1400` |

The control proves the release path is caused by the terminal outcome, not by the clock:
the same instant with no release holds the fresh id.

## What is frozen

- the three case ids, purchase ids, parameters and every expected observation;
- the clock (`1000`), owner, intent, timeout `60`, reservation TTL `90`, artifact retention
  `150`, fence retention `200`;
- the claim boundary and the pins on the two earlier packets.

A change to any of these needs a new packet id and a new digest.

## Commands

```text
node scripts/x402-fence-release-boundary-prereg.mjs
node scripts/x402-fence-release-boundary-sync.mjs
```

The pre-registered run refuses to run if the packet digest moved and prints the commit,
`packet sha256` and `report sha256`. The sync guard checks the packet digest, shape, the two
earlier packet pins, and two byte-identical pre-registered runs.

## Claim boundary

Three pre-registered in-process cases and their held control only. No network, no keys, no
settlement, no signer, no facilitator, no conformance claim, and no statement about safety,
correctness under adversarial load or production readiness. Passing is agreement with this
frozen packet, not a safety claim: `VERIFIED != SAFE` and `PASS != SAFE`.
