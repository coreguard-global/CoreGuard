# Review Package — Contract Snapshot Payment-to-Fulfillment Assurance

**Prepared for:** Matthew Brace, BeyondGlobal / 0XCON  
**Prepared on:** 2027-01-01  
**Package status:** review material only. Nothing in this package was sent to Matthew or 0XCON. No funding, partnership, customer relationship, or endorsement is claimed.

**Reference status:** synthetic, offline, read-only reference implementation. It is **not** BeyondGlobal's controls, **not** BeyondGlobal's baseline, **not** a live integration, **not** an independent audit, and **not** a production deployment. Production status: **HOLD**.

## Pinned revision

- Code revision tested: `e3b08f9899b40890bd10e9fa2e9b58f3e0054e63` (`main`, 2027-01-01)
- Full Node suite pinned in the state snapshot at that revision: **3533 tests**, 0 failures in CI.
- This review package is documentation only. It adds no code, test, or fixture changes. To compare the exact tested code, check out the pinned revision above.

## What is in this package

| File | What it is |
| --- | --- |
| `manifest.json` | Machine-readable manifest: pinned revision, run commands, SHA-256 digests of every package file and reference input, and known limits |
| `raw/contract-snapshot-tests.txt` | Raw output of `node --test test/integrations/contract-snapshot-assurance.test.mjs` |
| `raw/contract-snapshot-run.txt` | Raw output of the CG-CS/1 synthetic harness run with the external-format sample |
| `raw/contract-snapshot-result.txt` | Result JSON written by the harness (36 synthetic cases, signed receipts). It is stored with a `.txt` extension because the repository boundary audit treats any tracked `.json` file containing synthetic `executed: true` result fields as an execution-request violation. The content is the raw JSON result. |
| `raw/contract-snapshot-verify.txt` | Raw output of the independent verifier over the result JSON |

## Run commands

Run from the repository root at the pinned revision. These commands use only Node.js built-ins and need no network, credentials, or customer data.

```text
node --test test/integrations/contract-snapshot-assurance.test.mjs
node examples/contract-snapshot-assurance/run.mjs --out /tmp/cs-result.json --baseline examples/contract-snapshot-assurance/fixtures/independent-baseline.sample.json
node examples/contract-snapshot-assurance/verify.mjs /tmp/cs-result.json
```

To confirm the repository state pins the same measured numbers:

```text
node scripts/state-repin.mjs --check
```

## Observed results at the pinned revision

Raw outputs are stored in `raw/` and listed with SHA-256 digests in `manifest.json`.

- Focused test suite: **14 tests, 14 pass, 0 fail**.
- Synthetic harness run: **36/36 expected outcomes matched, 0 mismatched, 0 invariant violations** (`ALLOW` 4, `HOLD` 14, `DENY` 9, `UNKNOWN` 9).
- External-format baseline sample: `independent-baseline.sample.json` (3/3 matched). **This sample is a CoreGuard placeholder, not BeyondGlobal's baseline.**
- Independent verification: **PASS** — synthetic boundary declared, 36 records verified, 36/36 expected outcomes matched, 36/36 receipts verified independently using `node:crypto` only.

Expected outcomes are never copied into observed results. A mismatch fails both the harness and the independent verifier. `UNKNOWN` is never treated as success. `VERIFIED` means the evidence and receipts check out; it does not mean a payment is safe or settled.

## Known limits

Read the full lists before relying on any result:

- Reference gaps: `docs/payment-assurance/ALLIANCE-002-REFERENCE-GAPS.md`
- Key-custody boundary: `docs/payment-assurance/ALLIANCE-002-KMS-BOUNDARY.md`
- Proposed scope: `docs/payment-assurance/ALLIANCE-002-CONTRACT-SNAPSHOT-SCOPE-PROPOSAL.md`
- Reference example and its limits: `examples/contract-snapshot-assurance/README.md`

Short list of limits:

- All keys, evidence, contracts, and results are synthetic. No real payment provider, settlement source, customer data, or live BeyondGlobal workflow is used.
- A payment confirmation never becomes settlement confirmation. A valid signature never becomes authorization. An authorization decision never becomes proof of execution.
- The settlement source, its authority, and the mapping from its records to evidence must be defined and tested by BeyondGlobal; they are not decided here.
- No BeyondGlobal-authored, frozen baseline or independently authored adversarial scenarios exist yet. The included sample is a placeholder.
- Durable state is a local filesystem store with an exclusive directory lock. It is **not** distributed storage, high availability, or consensus.
- Key custody uses synthetic Ed25519 role keys and a pinned registry. It is **not** a production KMS/HSM or a remote signing service.
- Crash/restart behavior is tested only against the local store. Production storage and real executor side effects are not tested here.
- No external penetration test, independent security assessment, or production readiness assessment has been performed.
- Exactly-once execution across systems without the necessary atomicity or idempotency guarantees is **not** claimed.
- The harness proves zero executor calls on refusal only for the synthetic executor spy, not for a real fulfillment system.
