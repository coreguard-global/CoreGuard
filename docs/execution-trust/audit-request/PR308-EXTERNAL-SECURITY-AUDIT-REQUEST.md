# Request for Independent External Security Audit — CoreGuard PR #308

**Document status:** Prepared request package. Independent security audit **NOT_PERFORMED**. No auditor has been engaged, no audit contract is signed, and no audit result exists.

**Prepared on:** 2026-12-28

**Audit pin commit:** `78569709818106c104dd155373c6bbd10175881f` (the audit request package itself is added in a docs-only commit on PR #308 after this pin; package files are not part of the reviewed security logic).

**Requested by:** `[organization / legal entity]`, `[security contact]`, `[email]`

## 1. Engagement summary

CoreGuard requests a fixed-scope, source-only security review of PR #308: **Independent Execution Trust Infrastructure**, including the related verifier, payment-assurance hardening, and `EvidenceRegistryV4` contract changes already carried by the PR.

The review is ahead of any production claim or deployment decision. The code is an offline reference implementation with tests. This PR is the first security review of this work by an independent party.

**Prepared funding / timing:** `[budget range]`, `[preferred window]`, `[engagement model: fixed-scope review / review + remediation retest]`.

## 2. Exact code under review

| Item | Value |
|---|---|
| Repository | `https://github.com/coreguard-global/CoreGuard` |
| Pull request | [#308](https://github.com/coreguard-global/CoreGuard/pull/308) |
| Branch | `coreguardglobal-X:feat/independent-execution-trust` |
| Base commit SHA | `2b9be8f57dd8ab7209dca8c69728d692ecc1d9ae` |
| Audit pin commit SHA (code under review) | `78569709818106c104dd155373c6bbd10175881f` |
| PR head at preparation | `78569709818106c104dd155373c6bbd10175881f` (audit package added by a later docs-only commit) |
| Commits in PR at audit pin | 5 |
| Changed files | 122 (`8497` additions, `375` deletions) |
| PR predecessor | #243 is closed; #308 supersedes it and contains its commits |

Commits in scope, oldest first:

| Commit | Title |
|---|---|
| `e191f0ec1b8e92e1b8fd7338e6e731c3021a1f21` | Harden verification and receipt checks to fail closed |
| `76f7e898f7c75e41f0a9ae557dd688243c15ba21` | Add EvidenceRegistryV4 source and harden V3 rules |
| `2ae85c3f31f9e7f7790b31cbc26fe653679256f3` | Maintain cross-platform Python tests |
| `f71d971f269e436b6cfe6be90a3aeaf39554cf00` | feat(execution-trust): add independent execution trust infrastructure |
| `78569709818106c104dd155373c6bbd10175881f` | fix(execution-trust): close verifier binding gaps and add adversarial tests |

**Pin rule:** findings and the final report must name the audit pin SHA `78569709818106c104dd155373c6bbd10175881f`. The audit request package is added after this pin in a docs-only commit on PR #308 and is not code under review. If code changes, the new commit needs an explicit scope amendment; older review evidence does not automatically cover newer commits.

## 3. Audit scope

### 3.1 In scope — security review

1. **New Execution Trust package** (`packages/execution-trust/`): canonical JSON and Ed25519 records, key rotation and revocation, atomic validate-then-append log, same-inode POSIX `flock` and directory fallback lock, explicit UNKNOWN resolution, bundle/checkpoint verification, distributed replay fence, engine orchestration, local HTTP API and dashboard, CLI.
2. **Python lock helper** (`implementations/python/execution_trust_flock.py`): same-inode lock lifetime, parent-death release, timeout and signal behavior.
3. **Independent verifier and examples** (`examples/execution-trust/verify-bundle.mjs`, `demo.mjs`, `pilot-case.json`): offline, zero-import verification and its parity with the package verifier.
4. **Reproduction and measurement tooling**: `scripts/execution-trust-pilot.mjs`, `scripts/execution-trust-proof.mjs`, `benchmarks/execution-risk/run.mjs` and committed results.
5. **Smart contracts and deployment script**: `contracts/EvidenceRegistryV4.sol`, changes to `contracts/EvidenceRegistryV3.sol`, and `script/DeployEvidenceRegistryV4.s.sol` (source only; never executed).
6. **Changed existing security code in this PR**: `packages/verifier/index.js`, `packages/verifier/run.js`, `packages/payment-assurance/index.mjs`, `packages/payment-assurance/verify-receipt.mjs`, `packages/payment-assurance/verify-receipt.py`, `packages/crypto/index.js`, `examples/x402-payment-assurance/verify.mjs`, `scripts/x402-matrix-run.mjs`.
7. **Tests added or changed by this PR**: execution-trust tests, Foundry V4/V3 tests, verifier/anchor/tamper tests, payment-assurance and x402 parity tests, `test/ci/audit-log.test.js`. The reviewer must judge whether the tests actually check the claimed properties and whether any changed test weakens an assertion.
8. **Claims and documentation consistency**: `docs/execution-trust/*`, `docs/AUDIT-LOG.md`, `docs/EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md` — review for security claims that exceed code or test evidence. Generated metadata and badges are bookkeeping, not security logic.

### 3.2 Primary review files (mandatory deep review)

| Group | Files | Why |
|---|---|---|
| Trust core | `packages/execution-trust/crypto.mjs`, `records.mjs`, `lock.mjs`, `atomic-log.mjs`, `unknown.mjs`, `verifier.mjs`, `distributed-replay.mjs`, `engine.mjs`, `server.mjs`, `verify-cli.mjs`, `index.mjs` | Security properties, trust boundaries, state transitions, error paths |
| Lock helper | `implementations/python/execution_trust_flock.py` | Cross-process exclusion and lock release behavior |
| Independent verifier | `examples/execution-trust/verify-bundle.mjs` | Must verify without trusting package code; parity and fail-closed behavior |
| Product/repro tooling | `examples/execution-trust/demo.mjs`, `scripts/execution-trust-pilot.mjs`, `scripts/execution-trust-proof.mjs`, `benchmarks/execution-risk/run.mjs` | Offline claims, tamper tests, evidence packaging, deterministic results |
| Contracts | `contracts/EvidenceRegistryV4.sol`, `contracts/EvidenceRegistryV3.sol`, `script/DeployEvidenceRegistryV4.s.sol` | Authorization, replay, zero-sentinel guards, fees, withdrawal, deployment guards |
| Contract tests | `test/contract/EvidenceRegistryV4.t.sol`, `test/contract/EvidenceRegistryV4.invariant.t.sol`, `test/contract/EvidenceRegistryV3.t.sol` | Fuzz/invariant non-vacuity and coverage of contract properties |
| Changed existing security code | `packages/verifier/index.js`, `packages/verifier/run.js`, `packages/payment-assurance/index.mjs`, `packages/payment-assurance/verify-receipt.mjs`, `packages/payment-assurance/verify-receipt.py`, `packages/crypto/index.js`, `examples/x402-payment-assurance/verify.mjs`, `scripts/x402-matrix-run.mjs` | Regression and bypass review of fail-closed hardening |
| New/changed Node tests | `test/execution-trust/core.test.mjs`, `lock-multiprocess.test.mjs`, `api-integration.test.mjs`, `adversarial.test.mjs`, `append-worker.mjs`, all other changed `test/**` files | Test validity, race coverage, negative controls, adversarial attack coverage |

The complete 122-file manifest is in **`PR308-SCOPE-MANIFEST.json`** and repeated in **Appendix A** of this document.

### 3.3 Out of scope

- **No deployment or broadcast:** no mainnet/testnet contract deployment, no transaction signing or broadcast, no RPC calls, no live protocol interaction. Existing deployed V1/V2 registries are not modified or audited here.
- **No production service:** hosted API, authentication/authorization layer, TLS, rate limiting, HSM/KMS, key ceremony, backup operations, monitoring, and customer infrastructure are **NOT_BUILT** and out of scope.
- **No production fault-injection or load testing** on a production filesystem or cluster; current fence/log are local reference implementations.
- **No formal verification** and no proof of absence of defects; no cryptographic primitive design review beyond correct API usage of standard Ed25519/SHA-256 and Solidity ECDSA/ERC-1271.
- **No legal, regulatory, privacy, tax or financial-compliance review** (for example PCI DSS, SOC 2, ISO 27001). No such certification or compliance is claimed.
- **No commercial validation:** no paid pilot, customer, revenue, adoption, endorsement or investor claim is verified by this audit.
- **No Windows live execution requirement** unless separately agreed. The directory-lock fallback is in scope for code review; the multi-process test evidence was produced on Linux. State any platform gap explicitly.
- **No unrelated repository surfaces and no third-party dependency audit** except where a dependency directly affects the security properties above.

### 3.4 Security model and assumptions

- The threat model is local and evidence-focused: a party may tamper with files, replay records, submit conflicting evidence, cause crashes, supply stale authorization, or present a forged bundle. The reference package must fail closed where it claims to do so.
- The OS, Node.js runtime, Python runtime, filesystem `fsync`/`flock` semantics, and `node:crypto` / OpenSSL are trusted computing base unless the reviewer finds a usage error that invalidates that assumption.
- Signing material is held by the caller outside the package. Key custody, HSM, identity issuance and external checkpoint pinning are operational responsibilities outside this package.
- No network calls are made by the package or the standalone verifier. The local HTTP server binds to `127.0.0.1` by default and has no authentication layer; it is not intended for public exposure.
- A valid bundle means the evidence chain and its declared bindings are internally valid. **`VERIFIED != SAFE`.** It does not prove a payment is safe, final, settled, legally enforceable, or free of fraud.

### 3.5 Pre-audit internal adversarial pass

Before requesting this audit, an internal adversarial pass found and fixed four issues in the pinned code: the package verifier skipped request-authorization binding checks when observation was absent; the standalone verifier had parity gaps (resolution bindings/fields, record schema, key status); `COREGUARD_REQUIRE_FLOCK=1` could fall back to directory locking when the Python helper was missing; and the distributed replay fence accepted raw shard path aliases and leaked raw parse errors. Regression tests are in `test/execution-trust/adversarial.test.mjs` (12 Node tests); 5 Foundry V4 attack tests were also added. This was an internal pass, **not** an independent audit; the reviewer must verify the fixes, look for related bypasses, and assess the new tests.

## 4. Questions for the reviewer

For each question, answer **Yes / No / Partially / Not applicable**, name affected file and line, and give a proof of concept or reasoning. A "No" that identifies a real weakness is a valid and useful answer; do not assume the claims below are correct.

### 4.1 Claims, boundary, and side effects

- **Q-01 — Threat model completeness.** Does `docs/execution-trust/SECURITY-REVIEW.md` and the package README state the trust boundaries, attacker capabilities, and residual risks correctly? Name any missing threat or misleading statement.
- **Q-02 — Offline/no-key/no-broadcast boundary.** Does any reviewed path perform a network call, blockchain call, transaction broadcast, deployment, telemetry, or private-key operation? Check package code, examples, scripts, benchmark, tests, and deploy script. List every exception and classify it.

### 4.2 Canonicalization, signatures, keys, and record binding

- **Q-03 — Canonical JSON ambiguity.** Can two different JavaScript/JSON objects canonicalize to the same bytes, or can one object produce unstable output across key order, numeric edge cases, Unicode or malformed values? Check `crypto.mjs`, `records.mjs`, and the standalone verifier's copy.
- **Q-04 — Signature domain separation and cross-context replay.** Are Ed25519 signatures bound to the record kind, intent, request, authorization, bundle context, or any domain field they need? Can a valid signature for one record be replayed as another kind, intent, request, or bundle?
- **Q-05 — Key registry lifecycle.** Test unknown, malformed, not-yet-valid, expired, retired, and revoked keys. Are statuses evaluated at the correct time (`issuedAt` vs verification time), is rotation safe, and can a tampered bundle key registry make an invalid record verify?
- **Q-06 — Proof-carrying binding completeness.** Check the full chain `AUTHORIZATION -> EXECUTION_REQUEST -> EXECUTION_OBSERVATION -> RESOLUTION`. Are amount, asset, payee, target, authorization digest, request digest, calldata hash, expiry and timestamps enforced? Can any field be swapped, omitted, duplicated, or made inconsistent without detection?
- **Q-07 — Secret exposure.** Can signing material, private keys, or secrets appear in logs, bundles, errors, HTTP responses, dashboard output, exports, or crash artifacts? Check both positive paths and error paths.

### 4.3 Atomic evidence log, locking, crash consistency, and recovery

- **Q-08 — Atomic validate + append.** Is validation performed under the same cross-process lock as the append, with no TOCTOU window? Can a caller-supplied `validate` callback re-enter, block, or bypass signature/binding checks? Is the secure path the default?
- **Q-09 — Same-inode POSIX flock.** Verify the Python helper and JS wrapper for same-inode locking, lock-file creation/unlink races, symlink/path attacks, parent death, timeout, SIGKILL, stdout/stderr protocol desynchronization, and release ordering. Can two writers both believe they hold the lock?
- **Q-10 — Directory-lock fallback.** Review stale detection, PID reuse, owner token checks, same-inode rename, crash windows, and race conditions. Can a live lock be stolen or an orphaned lock remain forever? Does fallback silently weaken the documented guarantee, and is `COREGUARD_REQUIRE_FLOCK` sufficient to enforce production posture?
- **Q-11 — Crash consistency and durability.** Walk every crash point in temp-file write, `fsync`, `rename`, and directory `fsync`. Can an acknowledged append be lost, a partial state become readable, or a failure after rename make the caller think the write failed when it actually committed? Is orphan cleanup scoped only to files it owns?
- **Q-12 — Log verification fail-closed behavior.** Test malformed entries, non-array records, sequence gaps, non-string hashes, duplicate keys, missing signatures, and corrupt JSON. Does every malformed input return failure without throwing into a success path? Check `verifyEvidenceChain` and `recoverAtomicLog`.
- **Q-13 — Idempotency semantics.** Compare duplicate-with-identical-payload and conflicting-payload behavior. Does duplicate detection cover all signed fields, signatures, and caller-controlled metadata? Can two concurrent writers with the same key both append or produce different stored results?
- **Q-14 — Rollback, truncation, and freshness.** Can an attacker present a valid older prefix, a fork, or a bundle with no checkpoint? What does the checkpoint actually prove, and what extra external pinning is required to detect rollback? Check truncation, genesis mismatch, and `issuedAt` handling.

### 4.4 UNKNOWN resolution engine

- **Q-15 — No implicit success.** Find any path where a timeout, missing observation, empty evidence, duplicate report, malformed input, or server/API normalization turns UNKNOWN into SUCCESS or otherwise permits execution.
- **Q-16 — Quorum and source identity.** Are quorum counts based on distinct authenticated sources? Can one source submit multiple identities, duplicate candidates, contradictory states, negative/non-integer counts, or very large arrays to bypass or corrupt resolution?
- **Q-17 — Resolution binding and terminality.** Is a resolution bound to the unknown digest, intent, request, authorization, and state? Can a new resolution with a fresh idempotency key overwrite or contradict a terminal resolution, and do engine and verifier agree?
- **Q-18 — UNKNOWN input robustness.** Test malformed, deeply nested, oversized, or adversarial resolution requests for exceptions, partial writes, lock retention, or inconsistent log state.

### 4.5 Independent verifier, continuity, and distributed replay fence

- **Q-19 — Independent verifier parity.** Does `examples/execution-trust/verify-bundle.mjs` import package code, use the network, spawn processes, or trust a CoreGuard service? Compare it line-by-line with `packages/execution-trust/verifier.mjs` and `verify-cli.mjs`; list any check that exists in one and not the other. Do existing differential/adversarial tests cover the gap?
- **Q-20 — False VALID paths in bundle verification.** Try to make the verifier return `VALID_EVIDENCE_CHAIN` for: missing references, wrong record kind, duplicate idempotency key, expired authorization at request time, observation before request, SUCCESS/FAILURE without receipt, resolution below quorum, tampered key status, malformed checkpoint, truncated bundle, or extras/unknown fields. Report any bypass.
- **Q-21 — Trust continuity.** Check checkpoint signature/domain separation, checkpoint replay from an older log, fork/divergence detection, truncation below checkpoint count, genesis mismatch, and `seq`/`count` consistency. What remains undetectable without an external pinned checkpoint?
- **Q-22 — Distributed replay fence.** Review lock ordering and deadlock, shard path canonicalization and aliases/symlinks, duplicate shard paths, crashed partial writes, concurrent conflicting claims, `CONFLICT` / `INCONSISTENT` / `PARTIAL_FAILURE` handling, and `repair`. Can repair change an accepted digest or create split state? State the exact consistency boundary and why this is not a Byzantine consensus network.
- **Q-23 — Engine orchestration and misuse.** Are authorize/request/observe/unknown/resolve/export paths all bound and validated? Can a caller call the log directly without validation, or omit a check, and still produce a bundle accepted as valid? Identify insecure default API usage.

### 4.6 Local HTTP API and dashboard

- **Q-24 — Local API exposure.** Verify default bind address, Host/Origin/CORS handling, absence of authentication, DNS-rebinding/CSRF risk, request body limit behavior, slowloris/timeouts, and whether error paths leak internals. Is the "not for public exposure" warning sufficient for the reference package?
- **Q-25 — Input and error handling.** Check JSON parsing, prototype pollution, oversized/deep payloads, malformed method/path handling, unexpected exceptions, status codes, and stack-trace or path leakage in responses.
- **Q-26 — Dashboard and concurrency.** Check the dashboard for XSS/HTML injection, cache headers, and secret exposure. Run concurrent API calls against engine/log operations and check idempotency, locking, and response consistency.

### 4.7 Smart contracts and deployment script

- **Q-27 — Write-once and zero-sentinel guards.** Can `commitIntent` or `anchorProof` be replayed, reopened, or recorded with zero IDs/commitments/signer? Check dedicated mappings, zero-value checks, zero `verifierVersion`, result enum bounds, and whether storage/event values can diverge.
- **Q-28 — Signature, EIP-712, and ERC-1271.** Verify domain and type hashes match every signed field and include chain ID and verifying contract. Assess ECDSA `ecrecover` malleability (including high-`s`/`v` handling), ERC-1271 `staticcall`/return-magic/revert behavior, and cross-chain or cross-version (V2/V3/V4) replay.
- **Q-29 — Fee, treasury, and withdrawal.** Check intent binding and expiry at anchor time, exact `feeWei` including `feeWei == 0`, `msg.value` mismatch handling, treasury accounting, event ordering, `withdrawTreasury` authorization/zero-address/reentrancy, and whether forced ETH or accounting mismatch causes loss.
- **Q-30 — Deployment script safety.** Review `script/DeployEvidenceRegistryV4.s.sol` for chain allowlist, env validation, default broadcast sender behavior, and operator mistakes. The script is **NOT_EXECUTED**; confirm no deployment or broadcast occurs in tests or standard commands.
- **Q-31 — V3 changes and existing registries.** Review the V3 source/test changes and confirm they do not weaken live behavior or contradict the claim that existing V1/V2 registries are untouched. Identify any regression or accidental change.
- **Q-32 — Contract test quality.** Check whether the handler contract pinned by `targetContracts()` is actually exercised, whether invariants can pass vacuously, whether ghost accounting is complete, and which attack cases (signature malleability, ERC-1271 failure, fee zero/stray value, withdrawal reentrancy, cross-chain replay, result bounds) lack tests.

### 4.8 Changed existing verifier, payment-assurance, and x402 code

- **Q-33 — Fail-closed hardening review.** Review every changed line in `packages/verifier/*`, `packages/payment-assurance/*`, `packages/crypto/index.js`, `examples/x402-payment-assurance/verify.mjs`, and `scripts/x402-matrix-run.mjs`. Look for bypasses, incomplete fail-closed branches, behavior regression, Node/Python parity gaps, and whether any test assertion was weakened.
- **Q-34 — Governance/test integrity.** Review `test/ci/audit-log.test.js` and `docs/AUDIT-LOG.md`; confirm whether the change is meaningful for PR integrity and does not create a false assurance claim.

### 4.9 Reproduction, evidence, and final questions

- **Q-35 — Reproducibility on a clean checkout.** Clone the pinned head, run the commands in Section 6, and confirm or refute the baseline results in Section 5. Report environment differences and any dependency on the local machine, network, or generated state.
- **Q-36 — Claim consistency.** Compare the PR description, `docs/execution-trust/*`, and generated metadata against the code and tests. Flag any sentence that implies an audit, deployment, settlement safety, compliance, production readiness, proved absence of defects, or customer adoption.
- **Q-37 — Anything else.** Report any additional security issue in the scope of Section 3 that the questions above do not cover, including fail-open defaults, dangerous assumptions, or user-facing misuse paths.

## 5. Baseline evidence stated by the authors (not independent audit evidence)

These results were produced locally on the pinned head commit. The reviewer must independently reproduce or refute them. Passing tests do not prove absence of defects.

| Check | Local result on `78569709` |
|---|---|
| Full Node suite (`npm test`) | 2911 total: 2856 passed, 55 skipped, 0 failed |
| Execution Trust tests (18 original + 12 adversarial) | 30/30 |
| Internal adversarial attack tests | 12/12 |
| Focused state/docs/SBOM/claims/trust/badge suite | 70/70 |
| x402 pinned-tree guards after clean commit | 6/6 |
| Foundry contract suite (`test/contract/*`) | 78 passed, 0 failed |
| Execution-risk benchmark `--check` | 5/5 scenarios |
| Pilot runner | `PILOT_REPORT_READY`, 8/8 acceptance |
| Boundary audit | PASS, 0 violations |
| Lock sync | PASS, 27 workspaces |

Local environment used for these baseline runs: Linux, Node.js v24.22.1, Foundry v1.11.0 with solc 0.8.24. CI status on GitHub is not asserted here and is not a substitute for reviewer reproduction.

## 6. How to obtain and reproduce

No credentials or private infrastructure are required. Do not deploy, broadcast, or send transactions.

```text
git fetch https://github.com/coreguard-global/CoreGuard.git pull/308/head:pr-308
git switch pr-308
git rev-parse HEAD
# Expected: 78569709818106c104dd155373c6bbd10175881f
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-concurrency=1 \
  test/execution-trust/core.test.mjs \
  test/execution-trust/lock-multiprocess.test.mjs \
  test/execution-trust/api-integration.test.mjs
node examples/execution-trust/demo.mjs
node benchmarks/execution-risk/run.mjs --check
node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out /tmp/cg-et-pilot
node scripts/execution-trust-proof.mjs --out /tmp/cg-et-proof
node scripts/boundary-audit.mjs
npm test
```

Foundry reproduction (install Foundry and solc 0.8.24; the local baseline used offline cached solc):

```text
forge test --match-path "test/contract/*" --offline --use <path-to-solc-0.8.24>
```

Expected contract result: 73 tests passed, 0 failed. Do not run `script/DeployEvidenceRegistryV4.s.sol` with a broadcast flag or real keys.

## 7. Requested deliverables

1. **Executive summary** with overall risk conclusion, scope reviewed, exact commit, methodology, and limitations.
2. **Findings register** — one entry per issue with: unique ID, title, severity, affected file and line (and commit), category/CWE where useful, attack preconditions, impact, step-by-step proof of concept or test, evidence output, recommendation, and whether a retest is needed.
3. **Severity scale:** Critical (direct loss of funds/keys, full authorization or evidence-chain bypass, or equivalent), High (core security property bypass such as forged record, UNKNOWN-as-success, undetected replay/fork, or contract fund/authority flaw), Medium (limited-precondition bypass, local denial of service, or weak defense), Low (hardening/edge case), Informational (documentation, claim, or test-quality issue).
4. **Coverage and test-quality assessment:** which questions in Section 4 were answered, which checks were run, what was not covered, and whether any test is vacuous or weak.
5. **Remediation retest report** (if the engagement includes retest) that pins the new commit and verifies each finding is closed or records accepted residual risk.
6. **Signed final report** and, if agreed, a short scope-and-status statement that CoreGuard may quote without altering its meaning.

## 8. Rules of engagement

- Perform review on the pinned source and local test environments only. No mainnet/testnet deployment, no transaction broadcast, no live protocol calls, no third-party service testing, no social engineering.
- Do not use or request real private keys or customer data. If any secret or real credential is found in the repository, report it privately and do not publish it.
- Findings stay private between reviewer and `[security contact]` until a coordinated disclosure date. Do not use CoreGuard's name or logo in marketing without written approval.
- Report preliminary Critical/High issues promptly through the private channel; do not wait for the final report.
- Access is public repository access; no additional infrastructure is provided. Any request for private context must go through the security contact.

## 9. What must NOT be claimed before the audit is completed

Until a signed final audit report exists for the exact commit and its scope, and until any agreed remediation is retested, no CoreGuard material, PR text, pitch, website, or conversation may claim or imply any of the following.

| Prohibited claim or implication | Allowed wording before audit |
|---|---|
| "Audited", "security audited", "independent audit completed/passed", "auditor-approved", "third-party verified" | "Internal self-review completed; independent security audit not performed." |
| "Secure", "safe", "production-ready", "enterprise-grade", "battle-tested", "zero vulnerabilities", "no known vulnerabilities", "bug-free", "formally verified" | "Offline reference implementation with tests; security review pending." |
| "Certified", "compliant with SOC 2 / ISO 27001 / PCI DSS", or any regulatory/financial compliance claim | "No certification or compliance assessment has been performed." |
| "Deployed", "live on mainnet", "broadcast", "on-chain address exists for V4" | "Source only; `NOT_DEPLOYED / NOT_BROADCAST`." |
| "Payments are safe/settled/final" or "`VERIFIED` means safe" | "`VERIFIED` means the evidence chain is internally valid. `VERIFIED != SAFE`." |
| "Paid pilot completed", "customer adopted", "revenue", "design partner", "investor endorsed" | "Offline reference pilot shape; no paid customer pilot performed." |
| "HSM/KMS-backed", "production authentication/TLS/rate limiting", "public API available" | "Key custody and production hosting are `NOT_BUILT` and out of scope." |
| "Formal verification", "provably correct", "mathematically proven", "all attacks prevented" | "Tests and fuzz/invariant checks passed within their stated scope; no formal proof." |
| "Industry-standard benchmark", "market-leading", "beats competitors", or "independently validated benchmark" | "Deterministic offline reference benchmark; results are self-reported and reproducible from the pinned tree." |
| "Auditor found no issues" or quoting a draft finding as final | "No audit report exists yet." |
| "All tests passed" without the skip count | "Node suite: report total, passed, skipped and failed counts together for the pinned commit in the local environment." |
| "Byzantine consensus", "distributed consensus network", "globally consistent across organizations" | "Local reference replay fence with explicit consistency boundaries; not a Byzantine consensus network." |
| "Zero-knowledge proof" or any claim not implemented in this PR | State only what the code and tests implement. |

Also prohibited even after the audit: quoting findings out of scope, extending the auditor's opinion to deployments or future commits, or using an audit mark after the reviewed commit changes without a delta review.

## 10. Completion criteria for changing the claim

The claim may change from `INDEPENDENT_SECURITY_AUDIT: NOT_PERFORMED` only when all of the following exist:

1. A signed final report naming audit pin `78569709818106c104dd155373c6bbd10175881f` (or a later explicitly reviewed commit) and the exact scope.
2. All Critical and High findings resolved or explicitly accepted in writing with named residual risk; Medium/Low/Informational findings tracked with disposition.
3. A retest report for remediated code on a named new commit.
4. Human approval of any public wording, with the report link and scope limits kept visible.
5. No change to the reviewed code after the report without a delta review or an explicit statement that the audit no longer covers it.

## Appendix A — Complete changed-file list in PR #308

Counts: **29 P0**, **49 P1**, **44 P2**. All 122 changed files at audit pin `78569709818106c104dd155373c6bbd10175881f` are listed below.

| File | Status | Lines | Scope group | Priority |
|---|---|---:|---|---|
| `contracts/EvidenceRegistryV3.sol` | modified | +8 / -2 | contracts | P0-deep-review |
| `contracts/EvidenceRegistryV4.sol` | added | +327 / -0 | contracts | P0-deep-review |
| `script/DeployEvidenceRegistryV4.s.sol` | added | +48 / -0 | contracts | P0-deep-review |
| `implementations/python/execution_trust_flock.py` | added | +45 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/atomic-log.mjs` | added | +304 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/crypto.mjs` | added | +256 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/distributed-replay.mjs` | added | +167 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/engine.mjs` | added | +144 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/index.mjs` | added | +83 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/lock.mjs` | added | +218 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/package.json` | added | +26 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/records.mjs` | added | +270 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/server.mjs` | added | +204 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/unknown.mjs` | added | +159 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/verifier.mjs` | added | +295 / -0 | execution-trust-core | P0-deep-review |
| `packages/execution-trust/verify-cli.mjs` | added | +48 / -0 | execution-trust-core | P0-deep-review |
| `benchmarks/execution-risk/run.mjs` | added | +297 / -0 | execution-trust-repro-tests | P0-deep-review |
| `examples/execution-trust/demo.mjs` | added | +128 / -0 | execution-trust-repro-tests | P0-deep-review |
| `examples/execution-trust/verify-bundle.mjs` | added | +265 / -0 | execution-trust-repro-tests | P0-deep-review |
| `scripts/execution-trust-pilot.mjs` | added | +200 / -0 | execution-trust-repro-tests | P0-deep-review |
| `scripts/execution-trust-proof.mjs` | added | +118 / -0 | execution-trust-repro-tests | P0-deep-review |
| `examples/x402-payment-assurance/verify.mjs` | modified | +20 / -8 | verifier-payment-hardening | P0-deep-review |
| `packages/crypto/index.js` | modified | +6 / -1 | verifier-payment-hardening | P0-deep-review |
| `packages/payment-assurance/index.mjs` | modified | +4 / -1 | verifier-payment-hardening | P0-deep-review |
| `packages/payment-assurance/verify-receipt.mjs` | modified | +35 / -18 | verifier-payment-hardening | P0-deep-review |
| `packages/payment-assurance/verify-receipt.py` | modified | +23 / -5 | verifier-payment-hardening | P0-deep-review |
| `packages/verifier/index.js` | modified | +195 / -78 | verifier-payment-hardening | P0-deep-review |
| `packages/verifier/run.js` | modified | +74 / -58 | verifier-payment-hardening | P0-deep-review |
| `scripts/x402-matrix-run.mjs` | modified | +25 / -2 | verifier-payment-hardening | P0-deep-review |
| `package-lock.json` | modified | +12 / -0 | build-and-test-manifest | P1-supporting-review |
| `package.json` | modified | +11 / -6 | build-and-test-manifest | P1-supporting-review |
| `scripts/run-tests.mjs` | modified | +1 / -1 | build-and-test-manifest | P1-supporting-review |
| `test/contract/EvidenceRegistryV3.t.sol` | modified | +47 / -0 | contracts | P1-supporting-review |
| `test/contract/EvidenceRegistryV4.invariant.t.sol` | added | +788 / -0 | contracts | P1-supporting-review |
| `test/contract/EvidenceRegistryV4.t.sol` | added | +562 / -0 | contracts | P1-supporting-review |
| `AGENTS.md` | modified | +1 / -1 | docs-and-generated-metadata | P1-supporting-review |
| `README.md` | modified | +18 / -3 | docs-and-generated-metadata | P1-supporting-review |
| `docs/AUDIT-LOG.md` | added | +58 / -0 | docs-claims | P1-supporting-review |
| `docs/EVIDENCE-REGISTRY-V4-UPGRADE-PLAN.md` | added | +256 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/ARCHITECTURE.md` | added | +96 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/COMMERCIAL-PILOT-PACKAGE.md` | added | +82 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/EXECUTIVE-BRIEF-ar.md` | added | +43 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/EXECUTIVE-BRIEF.md` | added | +42 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/INDEPENDENT-VERIFICATION-KIT.md` | added | +59 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/INVESTOR-EVIDENCE-ROOM.md` | added | +118 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/README.md` | added | +82 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/SECURITY-REVIEW.md` | added | +80 / -0 | docs-claims | P1-supporting-review |
| `docs/execution-trust/TECHNICAL-PROOF-PACKAGE.md` | added | +67 / -0 | docs-claims | P1-supporting-review |
| `docs/payment-assurance/0XCON-COMPATIBILITY-MAPPING.md` | modified | +1 / -1 | docs-claims | P1-supporting-review |
| `packages/execution-trust/README.md` | added | +61 / -0 | execution-trust-core | P1-supporting-review |
| `benchmarks/execution-risk/README.md` | added | +32 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `benchmarks/execution-risk/results.json` | added | +69 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `examples/execution-trust/pilot-case.json` | added | +14 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `examples/execution-trust/README.md` | added | +17 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/execution-trust/adversarial.test.mjs` | added | +578 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/execution-trust/api-integration.test.mjs` | added | +201 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/execution-trust/append-worker.mjs` | added | +28 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/execution-trust/core.test.mjs` | added | +444 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/execution-trust/lock-multiprocess.test.mjs` | added | +110 / -0 | execution-trust-repro-tests | P1-supporting-review |
| `test/anchor/verify-run.test.js` | modified | +41 / -0 | tests | P1-supporting-review |
| `test/canonicalization/x402-fence-release-edges.test.mjs` | modified | +6 / -4 | tests | P1-supporting-review |
| `test/canonicalization/x402-resign-evidence-sync.test.mjs` | modified | +3 / -1 | tests | P1-supporting-review |
| `test/ci/audit-log.test.js` | added | +98 / -0 | tests | P1-supporting-review |
| `test/integrations/nachweis-python-parity.test.mjs` | modified | +8 / -6 | tests | P1-supporting-review |
| `test/integrations/payment-assurance-phase7-signing.test.mjs` | modified | +2 / -2 | tests | P1-supporting-review |
| `test/integrations/payment-assurance-sdk.test.mjs` | modified | +69 / -2 | tests | P1-supporting-review |
| `test/integrations/vaultfire-vf-cg-02.test.mjs` | modified | +8 / -6 | tests | P1-supporting-review |
| `test/integrations/x402-idempotency-parity.test.mjs` | modified | +23 / -6 | tests | P1-supporting-review |
| `test/integrations/x402-offer-race-parity.test.mjs` | modified | +10 / -8 | tests | P1-supporting-review |
| `test/integrations/x402-one-purchase-one-permit.test.mjs` | modified | +2 / -1 | tests | P1-supporting-review |
| `test/integrations/x402-outcome-v0.6-parity.test.mjs` | modified | +3 / -1 | tests | P1-supporting-review |
| `test/integrations/x402-payment-assurance.test.mjs` | modified | +29 / -1 | tests | P1-supporting-review |
| `test/integrations/x402-two-authorities-observations.test.mjs` | modified | +9 / -7 | tests | P1-supporting-review |
| `test/integrations/x402-two-authorities-v02.test.mjs` | modified | +7 / -5 | tests | P1-supporting-review |
| `test/integrations/x402-two-authorities.test.mjs` | modified | +9 / -7 | tests | P1-supporting-review |
| `test/p1/signer-auth-verifier.test.js` | modified | +13 / -1 | tests | P1-supporting-review |
| `test/tamper/verifier.test.js` | modified | +35 / -0 | tests | P1-supporting-review |
| `examples/x402-payment-assurance/manifest.json` | modified | +1 / -1 | verifier-payment-hardening | P1-supporting-review |
| `docs/adoption-dashboard.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/ARCHITECTURE.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/manifest.json` | modified | +4 / -4 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/state-boundary.svg` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/state-tests.svg` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/wall-badge-shield.svg` | modified | +4 / -4 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/wall/core-anchor.svg` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/assets/badges/wall/verifier-x3.svg` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/claims-registry.json` | modified | +37 / -37 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/COMMUNITY.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/CONTRIBUTOR-FUNNEL-en.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/CONTRIBUTOR-FUNNEL.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/COREDAO-KILLER-FEATURES.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/EVIDENCE-MATRIX.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/evidence-passport-v2.json` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/EXECUTIVE-SUMMARY.md` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/FUNDING.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/GRANT-APPLICATION-CORE-DAO.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/GRANT-APPLICATION-PI-NETWORK.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/HOW-TO-EVALUATE.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/i18n-pairs.json` | modified | +6 / -0 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/INTEGRATION-MATRIX-en.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/INTEGRATION-MATRIX.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/integration-registry.json` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/INVESTOR-ONE-PAGER-en.md` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/INVESTOR-ONE-PAGER.md` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/KNOWN-GAPS.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/LINKEDIN-CONTENT.md` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/MARKETING-PLAN.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/NUMBERS.html` | modified | +4 / -4 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/numbers.json` | modified | +4 / -4 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/PITCH-DECK.md` | modified | +2 / -2 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/PRODUCTION-ROADMAP.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/ROADMAP-4MONTH.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/sbom/coreguard-0.1.0.cdx.json` | modified | +14 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/SCF-BUILD-APPLICATION-V2.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/state-snapshot.json` | modified | +5 / -5 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/STATUS.md` | modified | +7 / -6 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/STELLAR-KILLER-FEATURES.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/TRINITY-CORE-STELLAR-PI.md` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/TRUST-CENTER-en.html` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/TRUST-CENTER.html` | modified | +3 / -3 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `docs/TWITTER-CONTENT.md` | modified | +4 / -4 | docs-and-generated-metadata | P2-bookkeeping-or-claims |
| `index.html` | modified | +1 / -1 | docs-and-generated-metadata | P2-bookkeeping-or-claims |

The machine-readable copy with additions/deletions, scope group, focus, and review priority is `PR308-SCOPE-MANIFEST.json`.
