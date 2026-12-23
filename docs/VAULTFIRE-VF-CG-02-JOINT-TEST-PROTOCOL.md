# Vaultfire x CoreGuard VF-CG-02 joint test protocol

**Status:** prepared; **not executed with Vaultfire**. No message, data, code
or sample has been exchanged with Vaultfire. This document is the proposed
protocol and shared record format for one bounded synthetic joint test.

**Goal:** agree a shared record shape for approval, execution, grants and
commitments, and let each side run its own verifier on the same public sample
without exchanging any secrets or real data.

## 1. Scope of the first joint test

- One synthetic test case: one hidden invoice, one approver principal, one
  executor principal, one approval and one execution bound to the same hidden
  invoice digest.
- Offline: no network, no wallets, no funds, no real customer data, no
  production keys.
- Each side keeps its own private material. Only public artifacts are shared:
  commitments, proof, signed statements, grants, public trust anchor and
  verification result.
- No secrets are shared: no private key, no hidden invoice, no invoice digest,
  no blinding, no proof nonce.

## 2. Contributions

| Party | Contribution |
|---|---|
| CoreGuard | Approval-to-execution binding layer, scope/authority verification, equality proof fixture, both independent verifiers, execution gate (`HOLD` on missing, failed or `UNKNOWN` proof), local reuse demonstration |
| Vaultfire | Their view of the consent/log format, required verification fields, any additional denial/acceptance conditions, and running their own verification on the public sample |
| Shared | Joint report, re-verifiable results, list of integration opportunities, written feedback |

Each party keeps its own pre-existing intellectual property. No code license,
exclusive right or free additional development obligation is created by this
test. Commercial discussion is separate and comes after the test.

## 3. Shared record format (v1)

The machine-readable shape is
`examples/vaultfire-vf-cg-02-private-equality/wire-format-v1.schema.json`.
It describes the public artifact and the bundle inside it.

### 3.1 Authority grant (`vf.authority-grant/1`)

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `vf.authority-grant/1` |
| `grantId` | string | unique grant identifier |
| `issuer` | object | `{ role: "TREASURY_ROOT", publicKeyHex }` |
| `subject` | object | `{ principal, role, publicKeyHex }` |
| `scope` | object | `{ operation, singleApproval }` |
| `validFrom`, `validUntil` | integer | epoch seconds |
| `note` | string | human note (optional) |
| `signature` | base64 | Ed25519 over canonical body without signature |

### 3.2 Approval statement (`vf.approval-statement/1`)

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `vf.approval-statement/1` |
| `profile` | string | `VAR/1` |
| `approvalId`, `executionId` | string | public correlation ids |
| `operation` | string | public authority scope |
| `commitment` | hex | Pedersen commitment to hidden invoice digest |
| `approvedExecutorPublicKeyHex` | hex | executor key the approver authorized |
| `authorityGrantId`, `authorityGrantDigest` | string | grant binding |
| `approvalEpoch` | integer | epoch seconds |
| `signer` | object | `{ principal, role, publicKeyHex }` |
| `signature` | base64 | Ed25519 over canonical body without signature |

### 3.3 Execution statement (`vf.execution-statement/1`)

Same as the approval statement, without `approvedExecutorPublicKeyHex`, with
`commitment` for the execution and `executionEpoch`. The execution signer must
equal the approval's `approvedExecutorPublicKeyHex`.

### 3.4 Equality proof (`VF/EQ-PROOF/v1`)

| Field | Type | Meaning |
|---|---|---|
| `profile`, `group`, `hash` | string | `VF/EQ-PROOF/v1`, `RFC3526-2048-MODP-14`, `SHA-256` |
| `commitments` | object | `{ approved: hex, executed: hex }`, must equal statement commitments |
| `challenge` | hex | 256-bit Fiat-Shamir challenge |
| `responseMessage` | hex | `s_m mod q` |
| `responseBlindApproved` | hex | `s_a mod q` |
| `responseBlindExecuted` | hex | `s_e mod q` |
| `transcriptDomain` | string | `CoreGuard/Vaultfire/VF-CG-02/EQ/v1` |

### 3.5 Public trust anchor (`coreguard.vf-cg-02.trust-anchor/1`)

| Field | Type | Meaning |
|---|---|---|
| `schema`, `fixture` | string | anchor schema and `VF-CG-02` |
| `root` | object | `{ role: "TREASURY_ROOT", publicKeyHex, keyId }` |

`keyId` is `sha256:` plus SHA-256 of the 32 raw public key bytes. Private keys
never appear in the anchor.

### 3.6 Public artifact (`coreguard.vf-cg-02.artifact/1`)

Contains schema, fixture, disclosure summary, trust root (matching the anchor),
crypto parameters, evaluation epoch, the bundle (grants, statements, proof),
negative controls with expected outcomes, and boundaries. It must not contain
any withheld invoice value, invoice digest, blinding, nonce or private key.

## 4. Joint test procedure

1. **Agreement (written, non-binding):** both sides confirm this protocol, the
   synthetic nature, the no-secret rule and the single-case scope.
2. **Format check:** Vaultfire reviews section 3 and
   `wire-format-v1.schema.json`, and returns field-level comments or confirms
   the shape. CoreGuard records any agreed changes as a new format version, not
   by silently editing the sample.
3. **Sample generation:** CoreGuard generates one fresh synthetic sample with
   the CSPRNG and publishes only `artifacts.json` and `trust-anchor.json`
   (plus their SHA-256 hashes) through the agreed channel.
4. **Independent verification:** each side runs its own verifier. CoreGuard runs
   `verify_independent.py` and `verify_independent_openssl.mjs`. Vaultfire runs
   their own implementation against the same two public files and the published
   anchor hash.
5. **Comparison:** both sides exchange only result summaries: outcome, codes,
   per-control outcome, verifier name, anchor hash and artifact hash. No
   secrets, no private data.
6. **Exception log:** any disagreement is written in the result template below
   with the exact input hash, expected code, actual code and reproduction step.
7. **Joint report:** a short public report states what agreed, what disagreed,
   what was not tested, and what integration work would be needed next.
8. **Written feedback:** Vaultfire is asked for the technical feedback in
   section 6. It is recorded as their statement, not as agreement unless they
   state agreement.

## 5. Comparison rules

| Result | Meaning |
|---|---|
| Both verifiers: bundle `PRIVATE_EQUALITY_VERIFIED`, codes `[]` | agreement |
| Both verifiers: same control code for each negative control | agreement |
| Different outcome or code | disagreement — log it and stop; do not normalize it away |
| One side cannot run | record as an environment gap, not as a pass |
| Verifier trusts a different anchor hash | trust-root disagreement — resolve before any result claim |

## 6. Written feedback requests for Vaultfire

Ask Vaultfire to answer in writing:

1. Does the shared record format carry the fields your approval and log flow
   needs? Which fields are missing or misnamed?
2. Are the commitment, proof and statement bindings sufficient for your
   verification requirements? What would you add?
3. What does your side need to run an independent verification (input files,
   anchor distribution, command/API)?
4. What must happen on `UNKNOWN`, missing proof, failed verification or reused
   approval in your system?
5. Which integration surface is realistic first: shared format only, SDK/API,
   or a bounded paid evaluation?
6. What does CoreGuard need to change before a second joint test?

## 7. Result and exception log template

| Field | Value |
|---|---|
| Test id / date | |
| Format version | `wire-format-v1` |
| Artifact SHA-256 | |
| Trust anchor SHA-256 | |
| CoreGuard verifier 1 (Python) result | |
| CoreGuard verifier 2 (Node/OpenSSL) result | |
| Vaultfire verifier name/version | |
| Vaultfire bundle result | |
| Controls compared / matched | |
| Disagreements (name, expected, actual, reproduction) | |
| Environment gaps | |
| What was not tested | |
| Written feedback received (quote, date, author) | |
| Next step agreed | |

## 8. Boundaries

This protocol is a proposal. It is not a partnership, endorsement, contract,
purchase order or funding commitment. Each party bears its own costs for the
synthetic test unless a separate written order form says otherwise. Any paid
evaluation, SDK/API work, referral or investment discussion happens in a
separate written commercial step after the joint report exists.
