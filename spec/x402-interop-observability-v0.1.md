# x402 interop observability — packet v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-08
**Packet id:** `x402-interop-observability-v0.1`
**Frozen bytes:** [`x402-interop-observability-v0.1.json`](x402-interop-observability-v0.1.json) — 5,760 bytes
**Digest:** `161cc9fa65640c3fe14b0e226b436ded49c894e0e4680725a41d45e3a9c27958`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. Landing it here gives the packet a commit pin instead of a comment id.

## What is frozen

The case set and the outcome names. Nothing else. A change to either is a new packet id and
a new digest, so a reviewer can tell "the packet moved" from "my copy drifted".

## Claim boundary

Case definitions and named outcomes only. No implementation in this packet, no conformance
claim, no interop result, no statement about safety, correctness under adversarial load, or
production readiness. `VERIFIED != SAFE` and `PASS != SAFE`. `proofBackend=NOT_BUILT`,
`zkClaim=NONE`, `L4=RESEARCH / NOT CLAIMABLE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The normalization is deliberate: a digest over raw
pasted bytes fails on someone else's line endings, and then nobody trusts the failure.

The published value was re-derived from this file before it was committed: 5,760 bytes and
`161cc9fa65640c3fe14b0e226b436ded49c894e0e4680725a41d45e3a9c27958` on node v24.22.1.

## Relationship to the canonicalization addendum

[`x402-terms-canonicalization-v0.1.md`](x402-terms-canonicalization-v0.1.md) is the addendum
to this packet: the packet fixes which outcomes must be named, and the addendum fixes how two
implementations arrive at the same canonical terms so the outcomes are about the same object.
Neither document asserts that any implementation passes either one.
