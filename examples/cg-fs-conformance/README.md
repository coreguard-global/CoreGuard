# CG-FS/1 conformance replay against the public FIRST_SEEN family

This directory answers the verification question DSHCorrectover raised on
okx/agent-trade-kit#32: a grant snapshot must be recomputable from the grant
record alone, or only the grantor can check the grant-vs-current diff.

CG-FS/1 stores both the normalized `tools/list` and its digest inside the grant
snapshot. The runner in this directory ignores the stored digest until it has
rebuilt it from `grant.tools` with CoreGuard's public normalizer. If the
recorded value does not recompute, the case is `UNVERIFIABLE` before any
BOUND/DRIFT decision.

## What it runs

`fixtures/first-seen-v1.json` is a byte-for-byte copy of
`DSHCorrectover/mcp-trust-failopen` `vectors/first-seen-v1.json`:

- source: https://github.com/DSHCorrectover/mcp-trust-failopen
- sha256: `f784c52a3f26cbee8a891d180821c38553194198b960dbd7e83ec750193fa46f`
- family: `first-seen` / `v1` (5 cases: BOUND x2, DRIFT x2, UNVERIFIABLE x1)
- family definition: CC0; checker: MIT; see the source repository for the
  license notice. CoreGuard does not claim authorship of the vector family.

## Run

    node examples/cg-fs-conformance/run.mjs

Measured output:

    FS1-bound              expected BOUND        family BOUND        core MATCH/MATCH
    FS2-drift-added        expected DRIFT        family DRIFT        core FIRST_SEEN/FIRST_SEEN
    FS3-unverifiable       expected UNVERIFIABLE family UNVERIFIABLE core INVALID/GRANT_DIGEST_MISMATCH
    FS4-drift-mutated      expected DRIFT        family DRIFT        core FIRST_SEEN/FIRST_SEEN
    FS5-bound-narrowed     expected BOUND        family BOUND        core FIRST_SEEN/FIRST_SEEN
    RESULT: 5/5 PASS - snapshots recomputed from the grant record alone: 4/5 - exit 0

The fifth case is deliberately transparent. The family asks whether the
current surface stays inside the granted surface, so a narrowed surface is
`BOUND`. CG-FS/1 asks the stricter question whether the grant boundary changed
at all, so its core verdict is `FIRST_SEEN` and re-consent is still required.
Both answers are printed; the conformance row is not used to hide the stricter
core behavior.

## Why the replay is independent

- The normalizer sorts tools by name and canonicalizes every kept field, so
  transport order and object key order do not change the digest.
- The canonicalizer keeps all fields on each tool entry, including unknown or
  future fields. A future `annotations` or `outputSchema` field cannot fall out
  of the boundary.
- The runner reads only the committed vector file and the public CoreGuard
  module. It does not call a server, use a clock, use keys or read grantor
  state.
- The fixture hash is checked before parsing. A changed vector file is refused.

## Boundary

This proves the CG-FS/1 verifier reproduces the published family verdicts on
the pinned five cases, and that the snapshot digest is recomputable from the
grant record. It does not prove the server is safe, that a tool is honest, or
that this is a new release tag. Row upgrade in the DSHCorrectover ledger remains
their decision and their release gate. `VERIFIED != SAFE`.
