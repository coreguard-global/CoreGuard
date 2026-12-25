# CoreGuard Adoption Dashboard

Machine-backed board â€” every number below is read from committed sources
(`docs/state-snapshot.json`, `docs/integration-registry.json`,
`docs/adoption-milestones.json`, `docs/risk-findings.json`,
`docs/reputation-registry.json`). External counters are 0 until a recorded,
authorized step appends a milestone; they are never invented upward.

## Platform level

- **L0 â€” PUBLIC / REPRODUCIBLE / OFFLINE**

## Control plane (derived from committed evidence only)

| Surface | Status |
|---|---|
| Verification L0 | PASS â€” offline reproducible |
| Verification L1 | RECORDED_ONLY â€” live receipts proven only when a real receipt is recorded |
| Verification L2 | REPLAY_CAPABLE â€” deterministic replay engine online |
| Verification L3 | AVAILABLE â€” merkle proof primitives |
| Verification L4 | RESEARCH â€” interface boundary only, no fake ZK |
| Integration â€” sandbox | AVAILABLE â€” npm run partner:sandbox (offline, mock chain) |
| Integration â€” webhook | AVAILABLE â€” CG-WH/1 receiver: HMAC + replay window + idempotency (npm run webhook) |
| Integration â€” adapters | DRY_RUN â€” 3 adapter(s), no live claim |
| Integration â€” production | UNKNOWN |
| Commercial revenue | $0 |
| Commercial customers | 0 verified |
| Commercial partners | 0 verified |

## Claim ceiling, badges & release gate (committed artifacts)

| Surface | Value |
|---|---|
| Claims tracked | 35 |
| Claims by status | VERIFIED 21 Â· UNKNOWN 6 Â· HYPOTHESIS 0 Â· RESEARCH 3 Â· GATED 3 Â· NOT_PERFORMED 2 |
| Claims depending on an external outcome | undefined |
| Claim-ceiling violations | 0 |
| Badges issued to anyone | 0 |
| Badge specimens (never issued) | 2 |
| Release gate | GATE_PASS â€” 18/18 legs, independence PASS |

The claim ceiling is the list of things this repository may say, with a
status each. undefined of them depend on an external outcome and are therefore
marked GATED, UNKNOWN or NOT_PERFORMED rather than verified. A badge is
issued to no one. The release gate is not a release authorization.

Zeroes here are a trust feature, never hidden. No percentage is printed:
every value is derived from a committed source or stays at its honest
default.

## Engineering truth (from the state snapshot)

| Metric | Value |
|---|---|
| Test suite | 2737 |
| Boundary audit | 2198 files / 0 violations |
| Docs-node contract | 141 executed Â· 91 skip-listed Â· 35 covered |
| Live-submission harness | PEOPLES_COURT_HARNESS_READY |

## Adoption surface (from the integration registry)

| Metric | Count |
|---|---|
| Adapters registered | 3 |
| Adapters in DRY_RUN | 3 |
| Adapters NOT_STARTED | 0 |
| Live adapters | 0 |
| Conformant | 0 |
| Outreach tracks | 6 |

## Risk findings & reputation (CG-RF/1 Â· CG-RP/1)

| Metric | Value |
|---|---|
| Risk findings version | CG-RF/1 |
| Risk findings (total) | 8 |
| Risk findings OPEN | 4 |
| Reputation version | CG-RP/1 |
| Reputation grade | UNPROVEN |
| Reputation score | 0 |

Findings are risk findings only â€” never a fuzzy safety score. Reputation
equals only recorded external milestones; engineering numbers are evidence,
not reputation.

## External milestones (append-only ledger)

| Metric | Count |
|---|---|
| External verifiers | 0 |
| Integrations | 0 |
| Conformant partners | 0 |
| Production deployments | 0 |
| Paid engagements | 0 |
| Funding | 0 |

No external milestone is claimed here until it is recorded.
