# Three-way boundary matrix: CoreGuard, Prokura, Correctover, with Metrecept as the external clock

Status: proposed shared workspace for the comparison opened in
`agentic-commerce-protocol/agentic-commerce-protocol#329`. Scope lines below
come from each participant's public comment in that thread. Nothing here is an
endorsement, adoption, certification, partnership or standardization-body
affiliation, and it does not relicense another participant's fixtures.

## The sentence to pin in the SEP

> Gap names must never collapse into probe verdicts. Probe outcomes and gap
> names are separate namespaces.

The machine-readable statement is
`spec/three-way-boundary-matrix-v0.1.json#gap_namespace_rule`. In CoreGuard's
baseline, `probes[].name` and `not_established_offline[].code` are separate
fields; no gap code equals a probe name, and a gap record does not carry
`ok`/`expected`/`actual`. `examples/three-way-boundary/run.mjs` checks this on
the committed report and fails by name if the sets overlap or a probe replaces
a gap.

## Matrix

| Layer | Offline artifact covers it? | CoreGuard | Prokura | Correctover | Metrecept |
|---|---|---|---|---|---|
| signature/integrity verification (offline) | yes | VAR/1 + nachweis/v1 offline baseline, `examples/var1-offline-assurance/baseline.json` | `prokura-verify` offline checks (Apache-2.0), integrity and signatures only | verifier-divergence corpus, 11 implementations x fixed vectors (DOI `10.5281/zenodo.24618874`); CCS receipt vectors (CC0-1.0 data, MIT checker) | not its layer |
| gate decision (policy-bound) | no | CoreGuard hosted gate — not covered by offline verifiers | Prokura hosted gate — not covered by offline verifiers | not its layer | not its layer |
| clock anchoring (independent time) | no | `clock-anchor.mjs` verifies an external proof; it supplies no clock | operator-clock comparison orders revocations; it does not establish clock correctness | not its layer | public clock-leaf layer: external leaf, inclusion proof, OTS/Bitcoin commitment |

Each row names the layer it exercises. No stack is credited for a layer its
offline artifact cannot check. Prokura's `prokura-verify` (Apache-2.0) sits on
Layer 1 only, alongside CoreGuard's VAR/1 verifier and Correctover's
verifier-divergence corpus; the Prokura hosted gate stays on Layer 2 and is
not covered by `prokura-verify`. Hosted gates stay symmetric on the gate row:
CoreGuard and Prokura are both named, neither is credited by an offline
artifact.

## What each participant brings to the comparison

Stated by each participant in the thread; this file records it, it does not
relicense or verify it:

- **CoreGuard (this repo):** runnable VAR/1 and nachweis/v1 offline baseline;
  gap/probe namespace separation; external clock-anchor request, fixture
  capture and proof verifier; offline Metrecept exhibit verifier. Candidate
  rows for the comparison: VAR/1 signature + drift probe, nachweis/v1 record
  hash and drift probe, missing-clock row, missing-key-freshness row.
- **Prokura:** `prokura-verify` offline checks (Apache-2.0), integrity and
  signatures only; hosted Prokura gate separate; operator-clock comparisons do
  not establish clock correctness. Runnable `nachweis/v1` fixtures offered and
  credited as rows in `spec/prokura-verify-fixture-credit-v0.1.json`.
- **Correctover:** verifier-divergence corpus (11 mainstream signature-verifier
  implementations x fixed vectors, SHA-256 manifest-locked, single-command
  clean-env replay); CCS receipt conformance vectors; offline-baseline replay
  harness; gap/verdict vocabulary. At pinned commit `dfdc80d4` the repository
  licences are CC0 1.0 Universal for vector data and MIT for the checker, and
  comment `8093579243` confirms that carrying fixtures needs no grant; earlier
  comment `8022709872` had noted scoped terms for commercial assurance use.
  Scope is signature-verifier divergence, not clock or gate, and the corpus is
  not a native VAR/1 approval-receipt set. Credited rows live in
  `spec/correctover-vector-credit-v0.1.json` and in the joint table.
- **Metrecept (external clock):** public clock-leaf layer with inclusion proof
  and OpenTimestamps/Bitcoin commitment. Its fixture anchor for CoreGuard's
  synthetic VAR/1 body digest is slot `20261224T02Z`, leaf index 0, root
  `efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674`.
  Clock layer only; a leaf does not vouch for what the digest names.

## Suggested fixture row shape

One row per (stack, layer, fixture) so a layer cannot inherit credit from
another:

```json
{
  "layer": "offline_signature_integrity",
  "stack": "CoreGuard",
  "fixture": "examples/var1-offline-assurance/fixtures/var1-receipt.json",
  "command": "node examples/var1-offline-assurance/run.mjs",
  "expected": "VERIFIED (offline consistency only)",
  "gaps": ["CLOCK_ANCHOR_MISSING", "ACCOUNTABLE_OWNER_NOT_ESTABLISHED"],
  "license": "MIT (CoreGuard repo)"
}
```

A clock row would use `layer: clock_anchoring`, stack `Metrecept`, fixture
`examples/var1-offline-assurance/clock-anchor-evidence-20261224T02Z.json`,
command `node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor`,
expected `EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE`, and still list the
five gaps that remain open.

## Prokura offline fixture rows (credited, not copied)

Prokura's public comment on #329 (comment `8089087256`, taheri-h) gave the
fixture paths, the two runnable commands and the licence; comment `8038467484`
named the first offline fixture set. CoreGuard pins those rows in
`spec/prokura-verify-fixture-credit-v0.1.json` and checks them with
`node examples/three-way-boundary/prokura-fixtures.mjs`.

| Row | Path | Files | Offline check it witnesses | Tree SHA-256 (prefix) |
|---|---|---|---|---|
| `pv-core` | `fixtures/` (top-level json) | 22 | nachweis allow/deny/step-up, Ed25519 strict vectors, JCS, Merkle, server-key window, synthetic chain and revocation | `8575fb498c11` |
| `pv-profiles` | `fixtures/profiles/` | 9 | profile decisions: clean, edited amount, swapped payee, tampered decision, proof absent, unknown id | `d33cc85fe681` |
| `pv-interop-ap2-trucehq-ambiguous-description` | `fixtures/interop/ap2-trucehq-ambiguous-description/` | 5 | signed user words; post-signing description edit fails verification (AP2 #393) | `8509b0e44c74` |
| `pv-interop-ap2-393-review-binding` | `fixtures/interop/ap2-393-review-binding/` | 7 | signed review_binding; post-signing terms_locale edit fails verification (AP2 #393) | `14b88ba8c730` |
| `pv-interop-ossf-66-signed-refusal-replay` | `fixtures/interop/ossf-66-signed-refusal-replay/` | 15 | signed deny bound to the refused intent; mutated amount, payee, format, NFD payee and duplicate key fail (OpenSSF #66) | `1d448bae16dc` |
| `pv-interop-ossf-61-revocation-tie` | `fixtures/interop/ossf-61-revocation-tie/` | 5 | same-instant revocation and status-read pair; ordering LAG or NOT_COMPARED (OpenSSF #61) | `7a9952e80d88` |
| `pv-interop-acp-343-approved-state-binding` | `fixtures/interop/acp-343-approved-state-binding/` | 11 | ACP PR #343 `conformance.approved_completion.json` and signed-state binding vectors | `f832ebe7bc29` |
| `pv-interop-x402-4116-signed-delivery-receipt` | `fixtures/interop/x402-4116-signed-delivery-receipt/` | 8 | seller-signed delivery receipt, buyer countersignature, hash-chained timeout refusal; tampered chain and body negatives | `44089c9ef096` |

The full digests and file lists are in the spec. `fixtures/interop/README.md`
is the interop index, not a row. No fixture byte is copied into CoreGuard.

> Offline fixtures: prokura-network/prokura-verify (Apache-2.0), credited by name; not copied into this repository.

Upstream: `prokura-network/prokura-verify` at commit
`ecd108b54449b21b4f4b23f435cfec0a83623231` (2026-12-24), Apache-2.0, package
version 0.3.1. Commands from the credit comment:

```text
cd verifier/typescript && npm install && npm test
cd verifier/python && pip install -e '.[test]' && pytest
```

On a clean clone of that commit, CoreGuard ran both commands on 2026-12-26:
the TypeScript suite reports 148 passing and 0 failing, and the Python suite
reports 148 passing and 0 failing. CoreGuard CI does not clone or install the
upstream repository; it checks the credit spec and the matrix link only.

Verify the pinned bytes from a local clone:

```text
git clone https://github.com/prokura-network/prokura-verify ../prokura-verify
node examples/three-way-boundary/prokura-fixtures.mjs --dir ../prokura-verify
```

`verifier/typescript/package.json` declares Apache-2.0, `LICENSE` starts with
Apache License Version 2.0, and the checker compares the pinned commit, the
manifest version, each row file list and the tree digests. These rows stay on
`offline_signature_integrity` only: they do not cover the hosted Prokura gate,
independent clock correctness, delivery, rail settlement or authority. Credit
by name is not endorsement, adoption, partnership or relicensing.

## Correctover vector rows (credited, divergence evidence)

DSHCorrectover's comment on #329 (`8093579243`) gave the pinned source, the
licence pair, the clean-clone replay shape and the boundary condition for a
joint table: the corpus is a verifier-divergence corpus, not a native
approval-receipt vector set. CoreGuard pins the rows in
`spec/correctover-vector-credit-v0.1.json` and checks them with
`node examples/three-way-boundary/correctover-vectors.mjs`.

Upstream: `DSHCorrectover/ccs-conformance-vectors` at commit
`dfdc80d423d98752c9b05bbd170c403d39848e23` (2026-12-26, package version
1.4.3). At the pinned commit `LICENSE` is Creative Commons CC0 1.0 Universal
for vector data and `checkers/LICENSE` is MIT for the checker; comment
`8093579243` confirms CC0/MIT and that fixture-carrying needs no grant. The
earlier comment `8022709872` noted scoped terms for commercial assurance use;
these facts are recorded, not argued as a legal opinion. The rows carry names,
file lists and tree digests only; no Correctover vector bytes are copied into
this repository.

> Offline vector data: DSHCorrectover/ccs-conformance-vectors at dfdc80d4 (CC0-1.0 vector data, MIT checker), credited by name as verifier-divergence evidence; not native VAR/1 fixtures and not copied into this repository.

Every Correctover row carries `evidence_kind: "verifier_divergence_evidence"`,
`native_var1_fixture: false`, `feeds: "three_way_boundary_tests"`, and lists
native VAR/1 approval receipts, hosted gate decisions, independent clock
knowledge and delivery/rail settlement/authority under `does_not_cover`. The
checker rejects any row or annotation that claims native VAR/1 status.

| Row | Vector set | Files | What it witnesses | Tree SHA-256 (prefix) |
|---|---|---|---|---|
| `cv-v141-conformance` | `vectors/v1.4.0-conformance/` | 514 | 66 signed CCS receipt cases: allow, deny and chain positives; tampered, temporal, structure, identity, chain, integrity and nonce negatives | `993bbf8f41da` |
| `cv-canonicalization-v1` | `vectors/canonicalization-v1/` | 17 | JCS (RFC 8785) numeric boundary vectors: integer -0 vs 0 preimages, rejected literal and numeric/string confusion with signature evidence | `5b26e9c5d931` |
| `cv-ed25519-small-order-divergence` | `vectors/ed25519-small-order-divergence-v0.1/` | 3 | zero-secret forged signature accepted by tweetnacl-1.4.0 and pyca-cryptography on identity-pk; both reject order2 | `3e3ca67f4981` |
| `cv-envelope-tamper` | `vectors/envelope-tamper-v1/` | 3 | top-level integrity field tampered while signed_payload stays intact, plus genuine control | `8b5f1d470c16` |
| `cv-detached-sig` | `vectors/detached-sig-v1/` | 8 | detached-signature allow, missing signature ERROR, payload tamper FAIL and signature tamper FAIL | `b0abcc59f5d2` |
| `cv-genuine-allow` | `vectors/genuine-allow-v0.1/` | 2 | genuine allow receipt signed by the corpus key with a caller-side pin | `a0ae756875c3` |
| `cv-goose-shell-policy` | `vectors/goose-shell-policy-negatives-v0.1/` | 9 | shell policy negatives: wrapper-hidden destructive program, git config override, find exec, compound command and deny precedence | `909042046ae1` |
| `cv-key-anchoring` | `vectors/key-anchoring-v0.1/` | 3 | self-consistent forged receipt accepted unpinned and rejected when pinned to the caller-held corpus key | `3cb163f405e5` |
| `cv-l3-rollback-evidence` | `vectors/l3-rollback-evidence-v0.1/` | 24 | linked rollback-evidence extension: valid, unbound, no transaction reference and unresolvable reference; provider pins | `5aba2d3f19f4` |
| `cv-mustfail-v1` | `vectors/mustfail-v1/` | 33 | admission-decision vectors: 11 single-call scenarios, 3 workflow chains, 14 MUST-FAIL plus 1 MUST-PASS control across seven dimensions | `1c28124e47f3` |
| `cv-v1120-reference` | `vectors/v1.1.20/` | 2 | single reference signed L1 receipt (legacy inventory-only set) | `2366b889a590` |
| `cv-v130-paired` | `vectors/v1.3.0/` | 11 | paired vectors: sidecar-key and in-process-key variants of two actions plus signed behavior observations | `11d27b64bb49` |
| `cv-x402-payto-custody` | `vectors/x402-payto-custody-verdicts-v0.1/` | 4 | x402 payTo custody verdicts with manifest pins | `0d459aa49294` |

The full digests, file lists and manifests are in the spec. Two sets without
`manifest.json` (`envelope-tamper-v1`, `genuine-allow-v0.1`) are pinned by
file list and tree digest; their replay text points at the CLI and the pin
stated in each README.

Seven per-vector divergence annotations travel with the rows:

| Annotation | Vector | Divergence evidence | File SHA-256 (prefix) |
|---|---|---|---|
| `cv-div-identity-accept` | `identity-accept.json` | tweetnacl-1.4.0 ACCEPT, pyca-cryptography ACCEPT; expected FAIL | `155ca1e6e418` |
| `cv-div-order2-reject` | `order2-reject.json` | tweetnacl-1.4.0 REJECT, pyca-cryptography REJECT; expected PASS | `c3d396183d88` |
| `cv-div-negzero` | `negzero/input.json` | integer -0 vs string "-0" wire text; canonical preimage differs from literal-preserving and numeric/string confusion preimages | `1aa8c6061a7e` |
| `cv-div-pluszero` | `pluszero/input.json` | plain 0/"0" baseline; different canonical preimage and signature | `9dd85d4aa4cb` |
| `cv-div-envelope-tampered-receipt` | `envelope-tampered-receipt.json` | top-level integrity.packages tampered while signed_payload and signature stay intact; ccs-verifier 1.8.1 reads PASS, 1.8.3 reads FAIL with envelope_divergence | `868a192a09ec` |
| `cv-div-control-genuine-receipt` | `control-genuine-receipt.json` | untampered control for the envelope divergence pair; expected PASS | `b4ccc9b15331` |
| `cv-div-forged-self-consistent-receipt` | `forged-self-consistent-receipt.json` | unpinned PASS-UNPINNED, pinned FAIL with anchor_match false | `8952b143130c` |

Each annotation carries vector, set, path, sha256, divergence, expected,
`evidence_kind: "verifier_divergence_evidence"`, `native_var1_fixture: false`
and `feeds: "three_way_boundary_tests"`. They are divergence evidence feeding
the three-way boundary tests, not native VAR/1 fixtures.

On a clean clone of the pinned commit, CoreGuard ran the repository's
independent checker (Python 3.12 with cryptography and jcs) on 2026-12-26:

```text
python checkers/independent_checker.py vectors/v1.4.0-conformance/
python checkers/independent_checker.py vectors/canonicalization-v1/
python checkers/independent_checker.py vectors/l3-rollback-evidence-v0.1/
python checkers/independent_checker.py vectors/v1.3.0/
python checkers/independent_checker.py vectors/ed25519-small-order-divergence-v0.1/
```

The conformance set verifies 66 cases and admits 73 receipts; canonicalization
verifies 2 cases; l3-rollback verifies 4 cases; v1.3.0 verifies its closed
legacy inventory of 10 pinned files. The small-order set verifies its manifest
and then exits 1 because it carries divergence inputs (`expected_results` and
`impl_results`) rather than `expected.json` case directories; that nonzero exit
is recorded in the spec, not hidden. Rows that replay through the
`ccs-verifier` CLI (`envelope-tamper`, `genuine-allow`, `key-anchoring`) record
the README pins in their replay text; CoreGuard did not run that CLI in this
pass. CoreGuard CI does not clone or install upstream.

Verify the pinned bytes from a local clone:

```text
git clone https://github.com/DSHCorrectover/ccs-conformance-vectors ../ccs-conformance-vectors
node examples/three-way-boundary/correctover-vectors.mjs --dir ../ccs-conformance-vectors
```

The checker compares the pinned commit, the CC0 and MIT licence headers, the
`pyproject.toml` version and MIT declaration, each row's file list and tree
digest, every listed manifest and every annotation digest. It also rejects a
vendored vector file if one appears in this repository. These rows stay on
`offline_signature_integrity` only; credit by name is not endorsement,
adoption, partnership or relicensing.

## Joint replayable fixture table

The next iteration DSHCorrectover asked for on #329: `prokura-verify`, CoreGuard
VAR/1 and the Correctover corpus in one replayable row shape. It lives in
`spec/three-way-joint-fixture-table-v0.1.json` and is checked by
`node examples/three-way-boundary/joint-fixture-table.mjs`.

| Participant | Rows | Evidence kind | Native VAR/1 fixture? | Pin | Licence |
|---|---|---|---|---|---|
| CoreGuard VAR/1 | 1 | `native_var1_fixture` | yes | `examples/var1-offline-assurance/fixtures/var1-receipt.json` | MIT (CoreGuard repo) |
| Prokura | 8 | `native_prokura_format_fixture` | no | `prokura-network/prokura-verify` @ `ecd108b5` | Apache-2.0 |
| Correctover | 13 | `verifier_divergence_evidence` | no | `DSHCorrectover/ccs-conformance-vectors` @ `dfdc80d4` | CC0-1.0 vector data, MIT checker |

Every row names layer, participant, `evidence_kind`, `native_var1_fixture`,
`feeds`, fixture, files, `tree_sha256`, expected, replay, licence, credit and
annotation. Row ids are `cg-var1-receipt` for the CoreGuard VAR/1 receipt,
`pv-row-<credit row>` for Prokura and `cv-row-<credit row>` for Correctover.
The 7 per-vector divergence annotations travel with the table so a reader sees
the divergence being exercised, not only a directory name. Only
the CoreGuard VAR/1 row may set `native_var1_fixture: true`; the checker fails
any Prokura or Correctover row that claims it, any Correctover row without the
divergence annotation, and any row that leaves `offline_signature_integrity`.
Hosted gate decisions, independent clocks, delivery, settlement and authority
stay out of the table. No participant fixture bytes are copied. Correctover is
invited to supply or replace rows per set or per vector under the same
annotation; the checker reads the table and both credit specs, so new rows are
held to the same rules.

Run it, or verify local clones in the same pass:

```text
node examples/three-way-boundary/joint-fixture-table.mjs
node examples/three-way-boundary/joint-fixture-table.mjs --prokura-dir ../prokura-verify --correctover-dir ../ccs-conformance-vectors
```

## CG-SPLIT/1 pre-registered rows (R1/R2)

The split case from this thread is executable, not advisory. The two
pre-registered rows live in `spec/three-way-boundary-matrix-v0.1.json`
(`settlement_split_rows`) and run with the same `node
examples/three-way-boundary/run.mjs` command.

| Row | Input | Verdict | Named signal | Age printed |
|---|---|---|---|---|
| R1 | atomic split echo; all allocations settle in the declared mode; sum predicate holds | `VERIFIED` | `SPLIT_VERIFIED` | n/a |
| R2 | forwarded echo, second hop missing | `INCOMPLETE` | `OBLIGATION_OUTSTANDING` | `obligationAgeSeconds`, `dueAt`, `overdue` |

R2 is evaluated twice in the committed rows: after 10 minutes it is
`INCOMPLETE` with age 600 and `overdue: false`; after 10 days it is still
`INCOMPLETE`, with age 864000 and `overdue: true`. The verdict stays the third
state while the printed age separates the two operational facts. It is not
`FAILED` and not `VERIFIED`, and no gap name collapses into a probe verdict.

A second-hop receipt dated after `now` also stays `INCOMPLETE` with its age
(`secondHopPendingAtNow: true`), so a receipt that arrives later cannot make an
earlier row look settled. A second-hop receipt dated before the first hop
executed fails closed with `SECOND_HOP_TIME_ORDER`; future is incomplete
because time may cure it, inversion is failed because time cannot.

Every row prints its `evaluationInstant` and `clockSource` beside the verdict.
The committed R1/R2 rows use the explicit `caller-supplied` clock source, so
two verifiers can see which clock decided future versus past.

Scope: offline execution consistency only. Synthetic rows only; no participant
data or fixture is copied or consumed. `VERIFIED != SAFE` and `PASS != SAFE`.

## Run it now

```text
node examples/three-way-boundary/run.mjs
node examples/three-way-boundary/prokura-fixtures.mjs
node examples/three-way-boundary/correctover-vectors.mjs
node examples/three-way-boundary/joint-fixture-table.mjs
node examples/var1-offline-assurance/run.mjs
node examples/var1-offline-assurance/metrecept-exhibit.mjs
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor
```

The first command checks only CoreGuard's committed report, this matrix, the
Prokura and Correctover fixture credit rows and the R1/R2 split rows; it does
not execute Prokura or Correctover code and does not claim their endorsement.
Prokura's fixture paths and Correctover's vector names are credited by name
with tree digests, not copied into this repo. Correctover can refine or
replace its rows in the ACP thread; the joint table holds every Correctover
row as divergence evidence feeding the three-way boundary tests, never as a
native VAR/1 fixture.
