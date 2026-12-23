# Vaultfire x CoreGuard — VF-CG-01 offline invoice conformance report

**Fixture:** VF-CG-01 · **Status:** executed and re-verifiable offline · **Date:** 2026-12-22
**Synthetic:** yes · **Network:** offline · **Funds / wallets / keys:** none

## 1. What this exercise proves, and what it does not prove

An invented invoice using the values proposed by Vaultfire (`VF-CG-01`,
revision `2`, treasury `T-4`, payee `V-7` / `V-8`, asset `TEST`, amount `4200`
minor units, operation `mock-prepare-payment`) is approved by a human bindings
record, then a mock prepare-payment execution record is compared against that
approval. The comparison distinguishes:

- **MATCH** — the executed record is byte-identical to the approved binding.
- **MISMATCH** — the binding is valid, but the executed record differs; the
  verdict fails closed and names the drifted field.
- **UNKNOWN** — a record or its binding evidence is missing; no VERIFIED result
  is issued.
- **INVALID** — the approval record is present but its own binding does not
  re-derive (fail closed).

**Scope boundaries (stated explicitly):**

- This is an **independent conformance exercise** built from the VF-CG-01
  values that Vaultfire proposed. No data, code, endpoint or message was
  exchanged with Vaultfire. It is **not** a live integration, a bilateral
  interoperability test, or a Vaultfire endorsement.
- The standalone re-verifier (`verify.mjs`) runs without the fixture generator
  and reads only the committed artifact, but it uses **CoreGuard's own
  published verification implementation** (`verifyConsent`, `verifyExecution`).
  It is **not** an independent third-party implementation.
- The fixture proves **approval-to-execution data binding and drift
  detection** over canonical bytes. It does **not** prove invoice
  confidentiality, does **not** provide a zero-knowledge or cryptographic
  equality proof that hides the invoice values, and does **not** prove that a
  verified receipt means the invoice was safe or delivered.

## 2. Fixture values (the exact invented record)

| Field | Value |
|---|---|
| Invoice | `VF-CG-01` |
| Revision | `2` |
| Treasury | `T-4` |
| Approved payee | `V-7` |
| Altered payee (Case 2) | `V-8` |
| Asset | `TEST` |
| Amount | `4200` TEST minor units |
| Operation | `mock-prepare-payment` |

No other invoice values are invented. No payment, wallet, key, live execution
or broadcast is involved.

## 3. Public schema and versions

| Surface | Version | Role in this exercise |
|---|---|---|
| Canonical encoding / commitments | `CGEP/1` | Deterministic canonical bytes and domain-separated SHA-256 commitments |
| Consent receipt | `CGCR/1` | Binds the approval to the exact canonical intent, policy and declared execution trace, with a pinned approval timestamp |
| Agent Commerce SDK | `AC-SDK/1` | `createConsent`, `verifyConsent`, `verifyExecution`, `nameDrift` |
| Authorization Firewall | `AC-FW/1` | Pre-execution gate and post-execution review vocabulary (`ALLOW` / `DENY`) |
| Risk taxonomy | `AGR/1` | Named drift classes such as `RECIPIENT_SUBSTITUTION` |

Implementation: `packages/agent-commerce/index.mjs`.
Specification: `docs/AGENT-COMMERCE-SECURITY-SPEC-V1.md`.

## 4. How approval is bound to execution

1. `createConsent` hashes the approved intent, policy and declared execution
   trace with the `CGEP/1` domains, then creates a `CGEP/1` receipt with a
   pinned approval timestamp. `receiptId` is recomputed over the pinned receipt.
2. The `CGCR/1` record carries the original intent, policy, declared trace,
   receipt and receipt id. Any byte changed in the record makes the
   re-derivation fail.
3. `verifyConsent` re-derives every commitment from the record's own bytes. It
   needs no CoreGuard server, no key and no network.
4. `verifyExecution` compares the presented execution trace against the
   approval binding. `nameDrift` and the `AGR/1` taxonomy name the drifted field
   and class.

The essential boundary: **a valid receipt proves the receipt's own bytes. It
does not prove that those bytes equal the originally approved invoice.** Case 2
shows this directly: the altered V-8 execution record verifies on its own
bytes (`verifyConsent` returns `VERIFIED`), yet verification against the V-7
approval returns `INVALID` with `RECIPIENT_SUBSTITUTION`.

## 5. Executed results

| Case | Expected at comparison boundary | CoreGuard verdict | Risk / named drift |
|---|---|---|---|
| 1. Exact match (V-7 → V-7) | `MATCH` | `VERIFIED` | `CLEAN`, no violations |
| 2. Changed payee (V-7 → V-8) | `MISMATCH` | `INVALID` | `RECIPIENT_SUBSTITUTION`; drift names `payee: approved V-7 -> executed V-8` |
| 2b. Altered record's own receipt | self-consistent | `verifyConsent` = `VERIFIED` | Still `INVALID` against the original approval |
| 3A. Missing approval record | `UNKNOWN` | none issued | missing `approvalRecord` |
| 3B. Missing execution record | `UNKNOWN` | none issued | missing `executionRecord` |
| 3C. Missing binding evidence | `UNKNOWN` | none issued | missing `approvalToExecutionBinding` |

The full records, receipt ids, failed checks, violation codes and drift text are
in `examples/vaultfire-vf-cg-01/artifacts.json`. The committed artifact embeds
the complete approval record and altered trace so the recorded outcomes can be
re-derived without running the generator.

## 6. Reproduce and re-verify standalone

Run the fixture generator:

`node examples/vaultfire-vf-cg-01/run.mjs`

It exits 0 only on the exact arc above and rewrites `artifacts.json`
byte-identically on every run.

Run the standalone re-verifier over the committed artifact:

`node examples/vaultfire-vf-cg-01/verify.mjs`

It recomputes each case with `verifyConsent` and `verifyExecution` only, and
fails closed if any re-derived outcome disagrees with the recorded or expected
outcome. "Standalone" means it runs without the generator and reads only the
committed artifact. It uses CoreGuard's published verification implementation;
it is **not** an independent third-party implementation and exchanges no data
with Vaultfire.

## 7. Privacy boundary (stated explicitly)

- Canonical commitments bind exact canonical fields and allow re-derivation.
  They do **not** hide those fields.
- A plain digest over guessable invoice values is **not** a confidentiality
  mechanism; a brute-force guess can be confirmed against the digest.
- This exercise establishes the **binding semantics** first.
- A zero-knowledge equality proof, a signed private commitment, or any
  privacy-preserving equality design is **research / not claimed** in this
  fixture. The follow-up fixture VF-CG-02 implements a privacy-preserving
  equality proof, an independent stdlib-only Python verifier, and a pinned
  synthetic authority chain: `docs/VAULTFIRE-VF-CG-02-PRIVATE-EQUALITY-REPORT.md`.
  VF-CG-02 is still synthetic offline conformance evidence, not a production
  capability and not an exchange with Vaultfire.

## 8. Standing limits

- The fixture is synthetic offline conformance evidence only. No exchange with
  Vaultfire code or systems occurred. It implies no commercial commitment,
  integration access, data sharing, introductions, funding, partnership or
  endorsement.
- `VERIFIED` does not mean `SAFE`. Execution verification does not decide
  delivery conformity (`DDE/1`).
- The actor is declared, never detected.
- The comparison boundary mapping is explicit: the native verifier emits
  `VERIFIED` / `INVALID`, the firewall emits `ALLOW` / `DENY`, and the
  comparison layer maps missing evidence to `UNKNOWN` rather than silently
  treating it as success.
