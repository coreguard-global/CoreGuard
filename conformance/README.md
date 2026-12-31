# CG-ZK/1 conformance corpus v0.1

A second implementation does not need this repository's code. It needs this file and `vectors.v0.1.json` next to it.

The corpus holds 12 vectors: 9 verifications that must bind, 3 that must refuse, one seal that must be rejected before an envelope exists. Each one carries the exact envelope bytes, the expectation, and the verdict the reference gate produced — not a description of the verdict.

## What a runner has to do

1. **Read a vector.** `kind: "verify"` carries `envelope` and `expectation`. `kind: "seal"` carries `input`.
2. **Re-derive the three digests.** canonical body, sorted keys, no whitespace, prefix-tagged (`envelopeDigest`, `domainDigest`, `publicInputsDigest`). The tags are part of the input to the hash: a domain digest must never be mistakable for an envelope digest.
3. **Compare the verdict fields exactly.** `bindingVerdict`, `verdict`, `code`, `l4Verdict`. `code: null` means "no refusal"; any other value is a code string, compared verbatim.
4. **For `kind: "seal"`,** reproduce `expected.sealCode` by refusing the input. An implementation that seals that input fails the vector.

Byte-for-byte agreement on digests, exact agreement on codes. Nothing else is graded.

## What the corpus does not contain

- No proof. No proof bytes that verify, no verification key, no circuit. `verdict` is `NOT_PROVEN` or `INVALID` in every vector, and a vector that recorded `VERIFIED` for a proof would be a lie about this build.
- No signature. A signed tag is declared, never verified: verifying one needs keys no runner in this protocol holds.
- No chain state. Nothing is fetched, resolved or replayed against a network.

## Divergence

A disagreement is a **finding**, not a bug report: it is filed with the vector id, the value your implementation produced, the value the corpus records, and the smallest input that shows the difference. It is never resolved by editing the corpus to match one implementation, and never by "both are acceptable". One of the two is wrong, or the specification is ambiguous — and an ambiguous specification is the finding.

## Why this exists before the cryptography

Binding defects are the ones that survive a correct proof: a valid proof attached to the wrong receipt, the wrong policy version, the wrong chain or the wrong circuit generation proves something true about nothing. That class of defect is testable with no proving system at all, which is why the corpus can exist today and why it is worth attacking now.

## Status

CG-ZK/1 is **RESEARCH**. The binding layer is implemented and tested; the envelope gate consumes **no circuit, prover or verifier**, so every vector here is about binding and refusals. A separate scoped range backend (`SIGMA_RANGE_MODP14`, `PRIVATE_SPENDING_LIMITS` only, self-reviewed) exists outside this corpus and does not raise the protocol claim level. L4 is not claimable, and no vector in this corpus can make it claimable. The corpus is generated from the gate by `scripts/zk-conformance-vectors.mjs` and checked for freshness on every run, so it cannot describe behaviour the code does not have. A clean-room Python 3 implementation (`conformance/independent/python/cgzk_binding.py`) reproduces every verify vector and digest; run it with `node scripts/zk-independent-check.mjs`.
