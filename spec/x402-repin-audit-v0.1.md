# x402 re-pin receipt profile v0.1 (`CG-X402-REPIN/1`)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` - **Date:** 2026-12-31
**Profile id:** `CG-X402-REPIN/1` - **Audit schema:** `CG-X402-REPIN-AUDIT/1`
**Target:** [x402-foundation/x402#4293](https://github.com/x402-foundation/x402/issues/4293)
**Pinned audit evidence:** [`examples/x402-issue-4293/repin-audit/evidence-3f64f48-to-df10aec.json`](../examples/x402-issue-4293/repin-audit/evidence-3f64f48-to-df10aec.json)

> **Boundary in one sentence.** Offline, this profile checks a declared
> production/test pin split against caller-supplied commit and diff evidence,
> keeps payment/recovery/price/status/verdict rule surfaces unchanged, and
> grades a captured free helper response as a read-only quote comparison only -
> never a settlement result, never a paid call and never a safety claim.

`VERIFIED != SAFE; PASS != SAFE.`

## 1. The question

Before a paid run, the production pin and the test-instance pin must be named
separately beside the frozen expectations. If production moves for website,
documentation or free-example reasons while the test instance stays on the
frozen pin, that move must not quietly become a terms move changing paid
routes, prices, status codes, verdicts, payment or recovery rules.

This profile audits one such move from supplied evidence. It prints:

- production pin before/after and whether it equals the declared upstream head;
- test pin before/after and whether it stays put;
- changed files classified under a default-deny allowlist;
- protected rule-surface blob pairs (unchanged or terms changed);
- shared route files restricted to no-removal, exact free-example additions;
- the frozen auth-state packet pin (`x402-auth-state-v0.2`);
- an optional read-only free-example observation, graded only as a read-only
  quote comparison and marked outside the paid run;
- whether the audit claim holds and every invariant failure by name.

## 2. Inputs (`CG-X402-REPIN-AUDIT/1`)

A JSON evidence object with:

- `auditSchema`: must be `CG-X402-REPIN-AUDIT/1`.
- `repository`: upstream repository name.
- `notice`: `declaredBy`, `claimedScope`, `productionBefore`,
  `productionAfter`, `testBefore`, `testAfter` (40-hex SHAs),
  `testInstanceStays` (boolean), plus optional comment metadata.
- `upstream`: `compareStatus`, `aheadBy`, `behindBy`, `mergeBase`,
  `baseCommit`, `headCommit`, `treeBefore`, `treeAfter`, `commits[]`
  (`sha`, `parents[]`, `committedAt`, `message`), `changedFiles[]` (`path`,
  `status`, `additions`, `deletions`, `blobBefore`, `blobAfter`), optional
  `diffBytes`/`diffSha256` and source query metadata.
- `frozenPacket`: `packetId`, `packetSha256`, `packetBytes`.
- `protectedSurfaces[]`: entries `{ path, blobBefore, blobAfter }`; all 18
  paths in section 3.2 must be present.
- `sharedFilePatches[]`: entries `{ path, patch }` for changed shared route
  files (`src/server.mjs`, `src/routers.mjs`).
- optional `readOnlyExampleObservation`: captured free helper response with
  `httpStatus`, `paymentRequiredHeaderPresent`, `observedAtUtc`,
  `responseBodyText`, `responseBodySha256` and response headers.

Malformed evidence (wrong schema, missing pin, bad SHA, non-integer counts,
missing arrays) throws with code `INVALID_AUDIT_EVIDENCE`; it is never graded
as a pass.

## 3. Rules

### 3.1 Pin split

- The production pin must move (`productionBefore !== productionAfter`).
- `productionBefore` must equal `upstream.baseCommit` and
  `productionAfter` must equal `upstream.headCommit`.
- `upstream.compareStatus` must be `ahead`, `behindBy` must be `0`,
  `mergeBase` must equal `baseCommit`, and `aheadBy` must equal the commit
  count.
- Commits must be linear from the base: the first commit's `parents` contains
  `baseCommit`, each later commit's `parents` contains the previous commit,
  and the last commit is `headCommit`.
- The test pin must stay stable (`testBefore === testAfter`) and
  `notice.testInstanceStays` must agree with that fact. The two pins print
  separately, never collapsed into one.
- `claimHolds` requires every invariant to hold and no terms-surface change.

### 3.2 Protected rule surfaces (`cg-x402-verify402-protected-surfaces/1`)

These 18 files must be present in `protectedSurfaces` with equal
`blobBefore`/`blobAfter`, and must not appear in `changedFiles`:

- `src/recovery.mjs`, `src/recovery-store.mjs`, `src/recovery-persistence.mjs`,
  `src/settlement-recovery.mjs`
- `src/payment-mode.mjs`, `src/payment-status.mjs`, `src/evm-payment.mjs`
- `src/config.mjs`, `src/openapi.mjs`, `src/paid-engine.mjs`,
  `src/facilitator-client.mjs`
- `src/preflight.mjs`, `src/inspect.mjs`
- `mcp-bridge/paid-call.mjs`, `mcp-bridge/payment-policy.mjs`,
  `mcp-bridge/pending-store.mjs`, `mcp-bridge/x402-client.mjs`,
  `mcp-bridge/index.mjs`

A changed blob or a missing protected entry fails closed and clears
`frozenTableStands`.

### 3.3 Default-deny changed-file classification

Only these categories are non-terms by default:

| Category | Paths |
|---|---|
| `documentation` | `README.md`, `CHANGELOG.md`, `examples/ONBOARDING.md`, `mcp-bridge/README.md`, `mcp-bridge/llms-install.md`, and `docs/*.md` |
| `website_ui` | `src/landing.html`, `src/site-mode.mjs`, `src/site/**` |
| `version_metadata` | `package.json`, `package-lock.json`, `server.json`, `mcp-bridge/package.json`, `mcp-bridge/package-lock.json`, `src/version.mjs` |
| `free_read_only_example` | `src/swap-example.mjs` |
| `tests` | `test/**/*.test.mjs` |
| `shared_route_file_restricted_additions` | `src/server.mjs`, `src/routers.mjs` under section 3.4 |

Any other changed path - including any unlisted source file, price config,
recovery module, paid route handler or MCP paid-call file - is
`terms_surface`. `termsChanged` is true when any `terms_surface` exists or a
protected blob changed.

### 3.4 Shared route files: restricted additions only

`src/server.mjs` and `src/routers.mjs` may only be `modified` with
`deletions === 0`, a supplied patch, no removed lines, and **every added line
matching the exact allowlist for the audited free LCX example wiring**:

- `src/server.mjs` (12 added lines): `createExample` import, `/lcx` sitemap
  entry, `lcxExample` constant, `app.get("/lcx/example", ...)` route and its
  `no-store` / `Retry-After: 30` / `503 example_unavailable` catch block;
- `src/routers.mjs` (8 added lines): the `routerExample(id)` function only.

Any other added line, any removed line, a missing patch or an addition count
that differs from the patch fails closed as `terms_surface`. This pins the
free-example scope exactly; a future route addition needs a new audit/review
rather than a quiet pass.

### 3.5 Frozen auth-state packet pin

`frozenPacket` must equal the committed packet:
`x402-auth-state-v0.2`, 77,496 bytes, SHA-256
`6aac0e01fdfddaeefdb83d5ca233a70d33730f1d68e58beb2bf7a658a8fe6d17`.
A mismatch fails the audit. `frozenTableStands` is true only when the packet
pin matches, the test pin is stable, protected surfaces are unchanged and
`termsChanged` is false.

### 3.6 Read-only example observation

When supplied, the observation body must hash to `responseBodySha256`, parse
as JSON, have `httpStatus === 200`, `paymentRequiredHeaderPresent === false`,
positive safe-integer `blockNumber`, positive digit-string `amount` and
`minimum` with `minimum <= amount`, a 40-hex `router`, non-empty `paths`, and
`original.verdict === "GO"`, `changed.verdict === "STOP"` with different valid
recipients. It prints `classification: "read_only_quote_comparison"` and always
`settlementResult: false`, `walletUsed: false`, `signingUsed: false`,
`paymentMade: false`, `outsidePaidRun: true`. An altered or malformed
observation fails the audit but never becomes a settlement result.

## 4. Measured result on the 3f64f48 -> df10aec move

- Production: `3f64f4805647fab046e9efd90601b51564438e09` ->
  `df10aecc65c825660c44af7096bf4eb298ac0ac7`; test instance stays
  `3f64f4805647fab046e9efd90601b51564438e09`; pins named separately.
- Range: 4 commits, ahead 4, behind 0, merge-base = base; 26 changed files.
- Categories: documentation 5, website_ui 10, version_metadata 6,
  free_read_only_example 1, tests 2, shared restricted additions 2,
  terms_surface 0. Protected surfaces 18/18 unchanged. Shared files add 12
  and 8 exact free-example lines with 0 deletions.
- `strictDocsWebsiteOnly: false`: the literal docs/website wording is broader
  than the diff (free example helper, restricted route additions, tests,
  version/lockfile metadata). `noPaidRuleSurfaceChanged: true` and
  `claimHolds: true`.
- Read-only LCX observation: HTTP 200, no payment-required header, body SHA-256
  `98a9eecbc2949f14ed4f3dcf7ced0b3791c99e57f4f0e606f19ca593bc730fc7`, block
  77846298, amount `62701604912214129`, minimum `62388096887653058`, original
  GO -> changed STOP, 2 hops. Not a settlement result and outside the paid run.

## 5. Negative controls

Ten tests cover: real evidence pass; pin mismatch; changed recovery file;
changed price config; omitted protected surface; shared patch adding a paid
route; shared patch removing a line; test-pin move; forged production pin;
frozen digest mismatch; altered read-only body; CLI canonical PASS/FAIL exit
codes. Each control must turn `claimHolds` false and name the failing
invariant.

## 6. Boundary

Caller-supplied commit, diff and read-only response evidence only. No network,
no wallet, no signer, no payment, no settlement, no chain read and no re-run of
the paid service. The commit tree and blob SHAs are GitHub object hashes
captured in evidence; this profile is not a formal proof of all semantic
behavior, it is a fail-closed allowlist plus exact protected-surface and patch
checks. A read-only quote comparison is never a paid-run verdict or settlement
result. No endorsement, adoption, partnership or audit claim is made about
verify402, its author or any x402 participant. `VERIFIED != SAFE; PASS != SAFE.`

## 7. Reproduce

```text
node packages/x402/repin-audit.mjs --evidence examples/x402-issue-4293/repin-audit/evidence-3f64f48-to-df10aec.json
node --test test/integrations/x402-repin-audit.test.mjs
```

Measured canonical report: 11,654 bytes, SHA-256
`2bf2e35361b48f18bbc4ff0e2f093b9e66ab82987e8e54fa516271b82a4cd353`.

## 8. Files

- Profile: `spec/x402-repin-audit-v0.1.md` (this file)
- Module/CLI: `packages/x402/repin-audit.mjs`
- Evidence: `examples/x402-issue-4293/repin-audit/evidence-3f64f48-to-df10aec.json`
- Report: `docs/x402-ISSUE-4293-REPIN-AUDIT-2026-12-31.md`
- Tests: `test/integrations/x402-repin-audit.test.mjs`
