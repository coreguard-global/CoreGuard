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
  not establish clock correctness. Runnable `nachweis/v1` fixtures offered.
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
node examples/var1-offline-assurance/run.mjs
node examples/var1-offline-assurance/metrecept-exhibit.mjs
node examples/var1-offline-assurance/clock-anchor.mjs --verify-fixture-anchor
```

The first command checks only CoreGuard's committed report, this matrix and the
R1/R2 split rows; it does not execute Prokura or Correctover code and does not
claim their endorsement. Prokura and Correctover can add their fixture paths in the ACP
thread; CoreGuard will add rows that name their source and licence without
copying their fixtures into this repo unless they choose to contribute them.
