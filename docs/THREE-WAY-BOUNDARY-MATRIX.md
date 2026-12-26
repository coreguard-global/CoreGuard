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
| signature/integrity verification (offline) | yes | VAR/1 + nachweis/v1 offline baseline, `examples/var1-offline-assurance/baseline.json` | `prokura-verify` offline checks (Apache-2.0), integrity and signatures only | verifier-divergence corpus, 11 implementations x fixed vectors (DOI `10.5281/zenodo.24618874`) | not its layer |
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
  clean-env replay); offline-baseline replay harness; gap/verdict vocabulary.
  Commercial assurance use needs license terms from
  `wangguigui@correctover.com`; public non-commercial replay needs no
  permission. Scope is signature-verifier divergence, not clock or gate.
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
node examples/var1-offline-assurance/run.mjs
node examples/var1-offline-assurance/metrecept-exhibit.mjs
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor
```

The first command checks only CoreGuard's committed report, this matrix, the
Prokura fixture credit rows and the R1/R2 split rows; it does not execute
Prokura or Correctover code and does not claim their endorsement. Prokura's
fixture paths are credited by name with tree digests, not copied into this repo.
Correctover can add its fixture paths in the ACP thread; CoreGuard will add rows
that name their source and licence without copying their fixtures into this
repo unless they choose to contribute them.
