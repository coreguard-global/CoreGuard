# CoreGuard Verification Profile (`coreguard-verification/1`)

Independent verification infrastructure. **Offline; no hosted check; no issuer-side trust; nothing inferred from prose.** A wallet/product that verifies internally can still interop with or compare against this profile, or ignore it — using it implies **no** endorsement, partnership, funding, merge, compensation, or customer relationship.

**Hard boundary:** `CONFORMANCE OK` != `VERIFIED`; `VERIFIED != SAFE`. Nothing here establishes safety, correctness, settlement, or adoption.

## Pieces
- `schema.json` — JSON Schema (draft 2020-12) for `coreguard-verification/1`.
- `index.mjs` — `adapt()` adapter + `runConformance()`. Reuses CoreGuard `checkDeclaredPolicy` (`CG-HANDOVER/1`) unmodified. `receiver_policy` absent → `not declared` (never inferred from behaviour); `hold`/`carry` about steps; matching by scope not prose; `not_checked` != `not_attempted` != `outside_scope` != invalid; `can't tell` when the inputs don't carry the field.
- `conformance.mjs` — standalone kit runner walking `fixtures/`. **A fixture nobody runs is a claim, not a test**; a missing expectation or a mismatch FAILS; empty fixture set FAILS.
- `fixtures/*.json` — `{name, input:{declared,trace,verdict}, expect:{result}}`; `expect.result` one of `not declared | no mismatch | mismatch | can't tell`.

## Run
`node packages/verification-profile/conformance.mjs` → exit 0 on `CONFORMANCE OK`. No network, no build, no issuer data.
