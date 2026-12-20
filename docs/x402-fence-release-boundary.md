# Fence-release boundary — separate coverage after Argus 0040

Argus seal `0040-coreguard-fence-identical-offer-race` passed against the conditions frozen
for that run. Its documented boundary includes the behaviour of a fresh purchase id outside
the concurrency fence. That boundary is scope, not a missing condition, and nothing here
changes the 0040 verdict.

This page records the separate coverage frozen on 2026-12-20 for that boundary:

- Packet: `spec/x402-fence-release-boundary-v0.1.json` — 5,508 bytes, digest
  `81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e`.
- Pre-registered run: `scripts/x402-fence-release-boundary-prereg.mjs`.
- Sync guard: `scripts/x402-fence-release-boundary-sync.mjs`.
- Test: `test/canonicalization/x402-fence-release-boundary.test.mjs`.
- Pointer doc: `spec/x402-fence-release-boundary-v0.1.md`.

The three cases cover the two exits from the cross-purchase intent fence:

1. earlier purchase settled → fence released → fresh purchase id reserves as a separate
   purchase, earlier settled row keeps its receipt;
2. control: earlier purchase unresolved, no release → fresh purchase id held with
   `INTENT_FENCE_HELD` and no gate row;
3. earlier purchase signed but unsettled → held before expiry, fresh purchase id reserves at
   expiry, earlier `SIGNED` row keeps its artifact.

The packet is separate coverage. It does not touch `x402-intent-fence-v0.1`,
`x402-identical-offer-v0.1`, Argus 0040, the frozen 0040 report, or the pilot results.
It is not a settlement, signer, facilitator, conformance or safety claim.
`VERIFIED != SAFE`, `PASS != SAFE`.
