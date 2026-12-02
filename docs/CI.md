# CoreGuard CI — the pipeline, measured

The pipeline is a product surface: a reviewer should be able to see what runs,
why it runs, and how to reproduce it without reading YAML. This page is the
hand-written companion to the generated [Arabic CI map](CI.html) and
[English mirror](CI-en.html).

## Stages

| Stage | Workflow | What it proves |
|---|---|---|
| Fast PR gate | `ci-fast.yml` | Numbers, state and Trust Center are single-sourced; CI contracts, action pins, the CI map and the security wiring are intact; every documented command still executes. |
| Full gate | `ci.yml` | Heavy evidence gates on both supported LTS runtimes, the suite split into four deterministic shards per runtime, Foundry contracts, demos, and the Soroban crate. |
| DDE evidence | `dde.yml` | Deterministic regeneration, replay, tamper detection, fuzz and perf budgets for the delivery/dispute boundary. |
| Intake | `intake.yml` | The real-fixture path: build → gate → convert (directory + zip) → reviewer extraction → engine verdict. |
| Scaffold | `scaffold.yml` | Both shipped templates generate into a clean directory and pass their own tests outside this tree. |
| Docs wire | `docs-contract.yml` | Every documented bash fence on the integration page is executed against a live endpoint. |
| State anchor | `state-anchor.yml` | A squash merge cannot leave `docs/state-snapshot.json` stale; drift becomes a reviewable re-pin PR. |
| Security | `codeql.yml`, `dependency-review.yml`, `scorecard.yml` | Static analysis, high-severity dependency review on PRs, and the OpenSSF Scorecard posture via the pinned CLI (JSON artifact; SARIF upload returns when the CLI ships a SARIF format). |
| CD | `pages-deploy.yml`, `release.yml` | Pages deploys are smoked against the live URL; a `v*` tag publishes the package closure with provenance, an SBOM and a GitHub Release. |
| Nightly | `nightly.yml` | A full suite on the newest runtime, the 10k benchmark, the mutation lab and a production-dependency audit. |

## Local reproduction

```text
npm run preflight          # Node, git, npm, Python ^3.14, IPv6 ::1
npm run prepush            # workflows, freeze, EOL, skip-token, re-pin, remote, docs
npm run state:check        # snapshot + public numbers + doc facts + Trust Center
npm run trust:check        # generated presentation surfaces
npm run docs:numbers:check # every live doc claim equals the snapshot
npm run ci:map:check       # the map matches the committed workflows
npm test                   # the full suite, snapshot-pinned
```

## Red-run policy

- A run with **zero jobs** is the signature of an unparseable workflow, not a
  failing step. `scripts/check-workflows.mjs` and
  `test/ci/workflow-yaml-contract.test.js` fail the push before GitHub sees it.
- A failed `main` run opens or updates exactly one issue labelled `ci-red`
  with the run URL, the failed jobs and the commit. It is never auto-closed.
- Do not rerun a red run until the failing assertion is named. The run log is
  the evidence; a rerun that hides it is not a fix.
- The historical register lives in
  [`docs/ci-postmortem-2026-09-20.md`](ci-postmortem-2026-09-20.md).

## Service level

| Lane | Target | Enforced by |
|---|---|---|
| Fast PR gate | ≤ 7 minutes | `timeout-minutes: 15` on `ci-fast.yml`; job order |
| Full gate | ≤ 20 minutes | per-job `timeout-minutes`; four shards per runtime |
| Nightly deep sweep | ≤ 45 minutes | `timeout-minutes: 45` |
| Release | ≤ 30 minutes | `timeout-minutes: 30` |

The targets are budgets, not claims. A run that exceeds one is a finding to
triage, and the per-job timeouts make a hang fail closed instead of burning
the runner.
