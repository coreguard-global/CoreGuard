# CoreGuard Enterprise Readiness Initiative v1.0

Status: PLAN with two local simulation slices (track 1 KMS/PKCS#11-shaped provider adapter; track 2 multi-region resilience simulation), both tested. Production remains HOLD.

## Goal

Turn the open gap list into a reviewable evidence table. Each item is labelled with its real state.

Status labels:
- VERIFIED: tested in this repository on a pinned revision.
- NOT_VERIFIED: claimed or partly built, but not tested on the pinned revision.
- NOT_BUILT: no code or artifact yet.
- NOT_PROVEN: needs an outside party or real operation.
- BLOCKED: needs funding, a provider, or an external assessor.

## Gap to target state

| Gap | Target state | Current state |
|---|---|---|
| KMS / HSM | Reference implementation + tests | PARTIAL: local reference and simulated PKCS#11 adapter are VERIFIED; real managed KMS/HSM is NOT_BUILT |
| Multi-region HA | Tested simulation | PARTIAL: local single-host simulation of failover, split-brain and restore is VERIFIED; real multi-region deployment is NOT_BUILT |
| External audit | Internal review done, independent audit pending | NOT_BUILT / NOT_PROVEN |
| SOC 2 / ISO | Readiness package | NOT_BUILT |
| Commercial billing | Working billing MVP | NOT_BUILT |
| Production integrations | Reproducible reference integrations | PARTIAL / NOT_VERIFIED |
| Customer adoption | Evaluations / pilots when real | NOT_PROVEN |
| SLA | Documented SLA framework | NOT_BUILT |
| Support | Operational support workflow | NOT_BUILT |

## Five tracks

1. Security and key management: key-provider interface, key lifecycle, signing service, software backend, PKCS#11 test path. Done: local reference and a simulated PKCS#11-shaped adapter (`examples/key-management-resilience/softhsm-pkcs11-provider.mjs`). Open: real SoftHSM2 token run and a managed KMS/HSM adapter. Simulation is not a physical HSM.
2. Resilience and multi-region simulation: three-region local simulation of failover, quorum commit, split-brain and restore (`examples/multi-region-resilience/`). Done: local failover, split-brain and restore scenarios with tests and an independent verifier. Open: real independent regions, a real consensus or replication system, network fault injection, backup encryption and off-site storage.
3. Integrations and SDKs: reference adapters, webhooks, independent receipt verification.
4. Commercial infrastructure: usage metering, plans, quotas, invoice engine, overage.
5. Enterprise governance and support: policies, risk register, incident response, SLA templates, support workflow.

## First slice

Start with track 1 (KMS reference + security hardening). It addresses a core trust gap and feeds later tracks.

## Second slice

Track 2 (multi-region resilience simulation) is the next slice. The local simulation at [examples/multi-region-resilience/](../../examples/multi-region-resilience/README.md) covers failover, split-brain and restore scenarios on one host. It is a reference model, not a consensus protocol or production HA.

## What this plan does not claim

- No enterprise HSM or managed KMS is owned or integrated.
- No multi-region production HA or SLA is claimed.
- No external security audit, SOC 2 report, or ISO 27001 certification exists.
- No customer, revenue, funding, or partnership is claimed.
- A reference implementation or local simulation is not a production service.

## Acceptance rule

No item moves to VERIFIED without a pinned revision, tests, and a reproducible command. No item moves past NOT_PROVEN without outside evidence.
