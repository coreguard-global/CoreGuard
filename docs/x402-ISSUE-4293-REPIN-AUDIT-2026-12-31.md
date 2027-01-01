# x402 issue #4293 - verify402 re-pin audit: 3f64f48 -> df10aec

**Target:** [x402-foundation/x402#4293](https://github.com/x402-foundation/x402/issues/4293)
**Notice:** [a32116150-ctrl comment 8256306171](https://github.com/x402-foundation/x402/issues/4293#issuecomment-8256306171) (2026-12-31T14:14:08Z)
**Thread reply:** [VoiceScapee comment 8258680658](https://github.com/x402-foundation/x402/issues/4293#issuecomment-8258680658)
**Date:** 2026-12-31
**Status:** measured, offline, reproducible audit packet `CG-X402-REPIN/1`
**Boundary:** caller-supplied commit/diff evidence plus one captured free GET.
No wallet, no signing, no payment, no settlement, no chain read and no paid
run. `VERIFIED != SAFE`; `PASS != SAFE`.

## 1. Result in one table

| Check | Result |
|---|---|
| Production pin before | `3f64f4805647fab046e9efd90601b51564438e09` |
| Production pin after | `df10aecc65c825660c44af7096bf4eb298ac0ac7` (matches `master` head) |
| Test-instance pin before / after | `3f64f4805647fab046e9efd90601b51564438e09` / unchanged |
| Pins named separately | yes |
| Upstream range | 4 commits, ahead 4, behind 0, merge-base = base |
| Changed files | 26 (default-deny classified; 0 terms-surface) |
| Protected rule surfaces | 18/18 blob-identical at both pins |
| Paid routes / prices / status codes / verdicts / payment / recovery changed | no |
| Frozen auth-state packet | `x402-auth-state-v0.2`, 77,496 bytes, unchanged |
| Frozen table stands | yes |
| Notice scope strictly docs/website only | no - also free example helper, restricted shared-file additions, tests, version/lockfile metadata |
| Read-only LCX example | HTTP 200, no payment header, GO -> STOP quote comparison; never a settlement result |
| Audit verdict | `claimHolds: true`, `invariantFailures: []` |

## 2. What the pinned range actually contains

Repository `a32116150-ctrl/verify402`, branch `master`, compare base
`3f64f4805647fab046e9efd90601b51564438e09` to head
`df10aecc65c825660c44af7096bf4eb298ac0ac7`. Four commits, linear:

1. `02a2f87d08e91e71bfcc2e3af752674a1c00d66a` - version/docs metadata for
   3.8.0 (12 files: changelog, README, onboarding, MCP docs, package/version
   manifests, MCP page). No code file changed in this commit.
2. `70eb66aa1e33e7aeed10832f731aa78664a99df8` - LCX demo page, assets, the new
   `src/swap-example.mjs`, restricted additions to `src/routers.mjs` and
   `src/server.mjs`, site-mode nav, and tests.
3. `a558c155475fed16560ef1651292b62cc136cce1` - lockfile pin `ws 8.23.4` only.
4. `df10aecc65c825660c44af7096bf4eb298ac0ac7` - LCX header button/menu order,
   site-mode/test/CSS updates.

26 changed files by default-deny category:

| Category | Count | Notes |
|---|---:|---|
| `documentation` | 5 | README, CHANGELOG, onboarding, MCP README/llms-install |
| `website_ui` | 10 | landing, site-mode, LCX page/assets, site CSS/menu/docs/blog |
| `version_metadata` | 6 | package/lock/server manifests, `src/version.mjs` |
| `free_read_only_example` | 1 | `src/swap-example.mjs` |
| `tests` | 2 | `test/site-mode.test.mjs`, `test/swap-example.test.mjs` |
| `shared_route_file_restricted_additions` | 2 | `src/server.mjs` +12/-0, `src/routers.mjs` +8/-0 |
| `terms_surface` | 0 | none |

The shared route files are not waved through by path: the patch is checked
line by line. `src/server.mjs` adds 12 lines (import `createExample`, `/lcx`
sitemap entry, `lcxExample` constant, `GET /lcx/example` route with no-store
and its `503 example_unavailable` catch). `src/routers.mjs` adds 8 lines (the
`routerExample(id)` helper). Both have zero removals and match the exact
allowlist in `CG-X402-REPIN/1`; any other addition or any removal fails closed.

The 18 protected files carry identical git blob IDs at both pins:
`src/recovery.mjs`, `src/recovery-store.mjs`, `src/recovery-persistence.mjs`,
`src/settlement-recovery.mjs`, `src/payment-mode.mjs`, `src/payment-status.mjs`,
`src/evm-payment.mjs`, `src/config.mjs`, `src/openapi.mjs`, `src/paid-engine.mjs`,
`src/facilitator-client.mjs`, `src/preflight.mjs`, `src/inspect.mjs`,
`mcp-bridge/paid-call.mjs`, `mcp-bridge/payment-policy.mjs`,
`mcp-bridge/pending-store.mjs`, `mcp-bridge/x402-client.mjs`,
`mcp-bridge/index.mjs`. Their git blob SHA-1 pairs are embedded in the evidence
file; all 18 pairs are equal, none is in `changedFiles`.

## 3. Pin split and frozen table

Production and test are printed separately, not collapsed:

- production before `3f64f48...` -> after `df10aec...` (matches declared head);
- test instance stays `3f64f48...` (`testPinStable: true`);
- pins were confirmed before any paid call, as the notice states; no paid call
  was made by this audit.

The frozen expectations packet stays pinned to `x402-auth-state-v0.2`:
77,496 bytes, SHA-256
`6aac0e01fdfddaeefdb83d5ca233a70d33730f1d68e58beb2bf7a658a8fe6d17`, matching
the committed `spec/x402-auth-state-v0.2.json`. Because the test pin did not
move and no paid rule surface changed, `frozenTableStands: true` and
`paidRuleSurfacesChanged: false`. The audit does not re-grade or alter any row
value; it records that this pin move leaves them standing.

## 4. Precision on "website and documentation only"

The notice's literal first line says "This is website and documentation only",
then names the free LCX helper and the version/lockfile updates. The measured
diff is therefore broader than strictly docs/website: it also adds
`src/swap-example.mjs`, 20 restricted free-example lines across
`src/server.mjs` and `src/routers.mjs`, two tests, and six
version/lockfile/server metadata files. `strictDocsWebsiteOnly` is `false`.

That is not a terms move: `termsChanged: false`,
`noPaidRuleSurfaceChanged: true`, and all 18 protected payment/recovery/rule
surfaces are byte-identical. The audit prints the categories beside the pin so
the wording cannot be read as "docs-only" while the free helper and route
wiring are invisible in the change record. Recommendation for future notices:
state "website/docs/free-example/version metadata" or attach the changed-file
categories; the important split - paid rule surfaces unchanged, test pin
stable - holds here.

## 5. Free LCX read-only observation (outside the paid run)

A single free `GET https://vex402.online/lcx/example` was captured at
2026-12-31T23:27:17Z (no wallet, no signing, no payment, no 402 challenge):

- HTTP 200, `content-type: application/json; charset=utf-8`,
  `cache-control: no-store`, `x-robots-tag: noindex`, no `PAYMENT-REQUIRED`
  header; body 668 bytes, SHA-256
  `98a9eecbc2949f14ed4f3dcf7ced0b3791c99e57f4f0e606f19ca593bc730fc7`.
- Block `77846298`; raw output `amount: "62701604912214129"`,
  `minimum: "62388096887653058"` (`minimum <= amount`); router
  `0x0000000000b1ae06c96aB73FF4360d7AeAaB56F0`; one quoted path with 2 hops
  (USDC -> USDT -> WETH).
- Original recipient `0x1111111111111111111111111111111111111111` verdict
  `GO`; changed recipient `0x2222222222222222222222222222222222222222` verdict
  `STOP`.

The audit grades this `read_only_quote_comparison`, with
`settlementResult: false`, `walletUsed: false`, `signingUsed: false`,
`paymentMade: false`, `outsidePaidRun: true`. A quote comparison is a read-only
finding; it is not a settlement result, not a paid-run row and not evidence
about the frozen table's paid outcomes. The captured quote is time-limited
(`remainingMs` in the response); only the captured bytes are graded, not
current prices.

## 6. Negative controls (10/10 focused tests)

The focused test file runs the real evidence plus mutations. Every mutation
must turn `claimHolds` false and name its invariant:

| Control | Result |
|---|---|
| real 3f64f48 -> df10aec evidence | PASS, `claimHolds: true`, 0 terms files |
| change `src/recovery.mjs` blob | FAIL, `termsChanged: true`, `protected_surface_changed` |
| change `src/config.mjs` blob | FAIL, `termsChanged: true` |
| omit `src/openapi.mjs` protected entry | FAIL, `protected_surface_missing`, frozen table false |
| shared `src/server.mjs` adds `app.post("/preflight-pay", ...)` | FAIL, `shared_patch_not_restricted` |
| shared `src/server.mjs` removes a line | FAIL, `shared_patch_not_restricted` |
| move test pin while claiming it stays | FAIL, `test_pin_claim_mismatch`, pin split false |
| forge production `after` pin | FAIL, `production_after_does_not_match_head` |
| change frozen packet digest | FAIL, frozen pin mismatch, table false |
| alter read-only body by one byte | FAIL, observation invalid, still `settlementResult: false` |
| CLI canonical PASS / mutated FAIL | exit 0 / exit 1 |

## 7. Reproduce

```text
node packages/x402/repin-audit.mjs --evidence examples/x402-issue-4293/repin-audit/evidence-3f64f48-to-df10aec.json
node --test test/integrations/x402-repin-audit.test.mjs
```

Measured canonical report: 11,654 bytes, SHA-256
`2bf2e35361b48f18bbc4ff0e2f093b9e66ab82987e8e54fa516271b82a4cd353`.
Evidence file: 17,714 bytes, SHA-256
`289a05eee996219b5a50f581e506b00053deaca5f7be915605922f015019147b`.
Focused tests: 10/10 pass. Full `npm test` was not run for this packet.

## 8. Boundary

Caller-supplied commit, diff and read-only response evidence only. No network,
no wallet, no signer, no payment, no settlement, no chain read and no re-run of
the paid service. Git blob equality proves the protected files are byte-identical
between the pins; the shared-file allowlist pins the only added lines; this is
not a formal semantic proof of every behavior. The free LCX example is outside
the paid run and is graded as a read-only quote comparison, never a settlement
result. No endorsement, adoption, partnership or independent audit of verify402,
its author, or any x402 #4293 participant is claimed.
`VERIFIED != SAFE; PASS != SAFE`.
