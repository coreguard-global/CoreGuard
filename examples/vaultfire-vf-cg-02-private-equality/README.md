# VF-CG-02 - private invoice equality with approver authority (Vaultfire x CoreGuard)

Synthetic offline conformance fixture. The hidden invoice, the Ed25519 keys,
the Pedersen blindings and the Fiat-Shamir proof nonces are generated at
runtime from the CSPRNG and are never written to the repo.

Revision note: after an external review of the first VF-CG-02 sample, the
generator no longer derives any secret from source labels or fixed seeds. Each
run creates fresh keys, a fresh hidden invoice, fresh blindings and fresh proof
nonces. Only public values are published: commitments, proof, signed
statements, grants, the public trust anchor and the result.

No data, code, endpoint or message is exchanged with Vaultfire. This is not a
live integration, not a Vaultfire review, endorsement or pilot. No network, no
wallets, no funds, no broadcast.

## The three gaps VF-CG-02 closes

| Gap in VF-CG-01 | VF-CG-02 mechanism | Verified by |
|---|---|---|
| Canonical digest binds bytes but reveals the invoice; no equality proof | Two Pedersen commitments to the hidden invoice digest plus a Fiat-Shamir Schnorr proof that both open to the same message | Both independent verifiers recompute the challenge and both equations; no withheld invoice value or digest is in the artifact |
| Re-verifier used CoreGuard's own implementation | Two independent verifiers: stdlib-only Python with pure-Python RFC 8032 Ed25519, and a separate Node.js verifier using OpenSSL Ed25519 | Both run on `artifacts.json`, agree on the bundle and all controls, and are checked against RFC 8032 test vector 1 |
| Approver identity and authority not shown | Public root trust anchor signs scope-limited grants to a named approver principal and executor principal; approval and execution statements are signed by those keys and bound into the proof transcript | Both verifiers load the anchor from `trust-anchor.json`, compare it with the artifact trust section, and check signatures, roles, principals, approved executor key, grant digests, scope and time windows |

## Files

- `run.mjs` - generator. Creates the hidden invoice, Ed25519 keys, Pedersen
  blindings and proof nonces from the CSPRNG at runtime, then writes
  `artifacts.json` and the public `trust-anchor.json`. Its leak check fails if a
  withheld invoice value or witness scalar would be written.
- `verify_independent.py` - first independent verifier (Python 3, stdlib only,
  no CoreGuard imports, no network, no pip installs). Carries its own group
  arithmetic, canonical JSON and pure-Python RFC 8032 Ed25519 verification.
- `verify_independent_openssl.mjs` - second independent verifier (Node.js
  built-ins only, no CoreGuard imports). Uses OpenSSL Ed25519 via `node:crypto`
  and its own group arithmetic and canonical JSON.
- `gate.mjs` - local reference execution gate. `ALLOW` only for
  `PRIVATE_EQUALITY_VERIFIED` with no codes, a valid approval id and an unused
  approval id. `UNKNOWN`, failed, missing or malformed results are `HOLD`.
- `trust-anchor.json` - public trust anchor: the synthetic treasury root public
  key and its key id. The private key exists only in memory during a run.
- `artifacts.json` - committed public evidence: public context, two grants,
  approval and execution statements, equality proof, 11 negative controls and
  boundaries. No withheld invoice value (id, revision, treasury, asset, amount,
  payee), invoice digest, blinding, nonce or private key is in this file.
- `wire-format-v1.schema.json` - machine-readable shared record shape for a
  joint test with Vaultfire.
- `README.md` - this file.

Reports:
`docs/VAULTFIRE-VF-CG-02-PRIVATE-EQUALITY-REPORT.md`,
`docs/VAULTFIRE-VF-CG-02-SECURITY-REVIEW-CHECKLIST.md`,
`docs/VAULTFIRE-VF-CG-02-JOINT-TEST-PROTOCOL.md`.

## Run

Generate a fresh sample (writes `artifacts.json` and `trust-anchor.json`):

    node examples/vaultfire-vf-cg-02-private-equality/run.mjs

Verify independently (either verifier, no CoreGuard code, no keys, no network):

    python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py
    node examples/vaultfire-vf-cg-02-private-equality/verify_independent_openssl.mjs

Run the focused test file:

    node --test test/integrations/vaultfire-vf-cg-02.test.mjs

Current measured result on the committed artifact: bundle
`PRIVATE_EQUALITY_VERIFIED` with 0 codes; 11/11 negative controls fail with
their exact expected code; both verifiers agree; malformed-input mutations fail
closed without a crash. Each generator run produces new keys, invoice,
blindings and proof nonces.

Committed hashes:

- `artifacts.json` sha256:
  `28248e82efb909272c63b88c408cfb8711d563e3601678ad4ad8e894dc28c4e0`
- `trust-anchor.json` sha256:
  `7cb22704692c0a68c856fa6bbe5b94e76df880a1d3b1b045668a2fa1868e1aee`
- `verify_independent_openssl.mjs` sha256:
  `f2be9bfdde5b8b8c60e534394dff41293f885de34a0af33d7574b21e5d46accf`

## Construction in brief

- Hidden message `m`: SHA-256 of the RFC 8785 canonical invoice, read as an
  integer below `q`. It never leaves the generator.
- Group: RFC 3526 2048-bit MODP group 14 (`p` safe prime, order `q = (p-1)/2`,
  2047 bits). `g = 4`; `h` is the first non-1 square of
  `SHA-512("CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1:" + counter)` mod `p`,
  so `log_g(h)` is unknown.
- Commitments: `C_a = g^m h^r_a` (approver) and `C_e = g^m h^r_e` (executor)
  with independent secret blindings from the CSPRNG. Pedersen commitments are
  perfectly hiding and binding under the discrete-log assumption.
- Proof: Fiat-Shamir Schnorr proof of knowledge of `(m, r_a, r_e)` such that
  both commitments open to the same `m` on `g`. The challenge hashes the
  domain, group, `g`, `h`, both commitments, both statement digests and both
  first-message group elements. The verifier rebuilds the first messages from
  the responses and checks the challenge. No `m`, blinding, nonce or invoice
  field is revealed.
- Statements: approval names `approvalId`, `executionId`, operation, commitment
  `C_a`, the approved executor public key, grant id/digest, epoch and signer;
  execution names the same ids, commitment `C_e`, grant id/digest, epoch and
  signer. Both are Ed25519 signatures over canonical statement bodies. The
  proof transcript binds both statement digests, so statements, grants and
  proof cannot be mixed or swapped.
- Authority: a fresh synthetic treasury root key signs one grant for
  `human:vf-operator-7` (`TREASURY_APPROVER`) and one for
  `agent:vaultfire-mock-agent` (`PAYMENT_PREPARER`) with operation scope and a
  900-second validity window. Its public key is published in
  `trust-anchor.json`; both verifiers reject a missing or mismatched anchor
  with `TRUST_ROOT_MISMATCH`. The execution signer must equal the approver's
  declared `approvedExecutorPublicKeyHex`.

## Negative controls (each must fail with one exact code)

| Control | What is wrong | Expected code |
|---|---|---|
| `tampered_proof_response` | one proof response changed | `EQUALITY_PROOF_INVALID` |
| `mismatched_invoice_commitment` | approved and executed invoices differ; signatures and grants valid but no equality proof exists | `EQUALITY_PROOF_INVALID` |
| `tampered_approval_signature` | one bit of the approver signature flipped | `APPROVAL_SIGNATURE_INVALID` |
| `tampered_execution_signature` | one bit of the executor signature flipped | `EXECUTION_SIGNATURE_INVALID` |
| `tampered_grant_signature` | one bit of the root signature on a grant flipped | `GRANT_SIGNATURE_INVALID` |
| `rogue_approver_key` | valid approval signed by a rogue key claiming the approver principal; the grant names another key | `AUTHORITY_KEY_MISMATCH` |
| `expired_authority` | all signatures and proof valid, both epochs one second past the grant window | `AUTHORITY_EXPIRED` |
| `executor_not_approved` | approval names a different executor key than the one that signed execution | `EXECUTOR_NOT_APPROVED` |
| `authority_scope_mismatch` | both statements name an operation outside the granted scope | `AUTHORITY_SCOPE_MISMATCH` |
| `authority_not_yet_valid` | all signatures and proof valid, both epochs before the grant window | `AUTHORITY_NOT_YET_VALID` |
| `time_order_inverted` | both epochs inside the window, execution dated before approval | `TIME_ORDER_INVALID` |

The test file also feeds malformed artifacts (missing proof, unknown profile,
non-hex or non-subgroup commitment, out-of-range response, truncated or bad
base64 signature, string epoch, missing grant subject, wrong trust root,
missing controls, invalid JSON) to both verifiers and requires a managed
failure, never a crash.

## Execution gate, reuse and UNKNOWN

`gate.mjs` is a local reference policy, not a global consumption service:

- `PRIVATE_EQUALITY_VERIFIED` with `codes: []` and a fresh approval id ->
  `ALLOW` and the approval id is added to the local consumed set.
- The same approval id again -> `HOLD` with `APPROVAL_REUSED`.
- `FAILED` -> `HOLD` with the verifier codes.
- `UNKNOWN`, missing, empty or unrecognised outcome, missing codes or malformed
  result -> `HOLD` with `UNKNOWN_NOT_EXECUTABLE` (or a named failure code).
- A missing or empty approval id -> `HOLD` with `APPROVAL_ID_REQUIRED`.

Local single use is demonstrated; global cross-system replay protection is NOT
built in this sample.

## What this proves and what it does not

Proves, for this synthetic fixture, offline: the two commitments open to the
same hidden invoice digest; the approval and execution are signed by keys
authorized by the public root anchor for the named principals and operation;
the execution key is the one the approval named; both events fall inside the
grant window and are ordered; the statements are bound into the proof; changing
any of those fails with a named code; `UNKNOWN` does not permit execution.

Does not prove: production privacy or security (external cryptographic review
has not been performed); that `human:vf-operator-7` is a real unique natural
person; that the root public key was distributed through a real organisational
channel; that the hidden invoice is what the human actually saw on screen; that
hidden invoice fields satisfy policy limits such as a maximum amount (separate
range proof or selective disclosure needed); global single use across systems;
delivery or settlement; that the merchant was honest.

History note: the first committed VF-CG-02 sample derived synthetic secrets
from public labels. Those synthetic test values remain in immutable git history
and are not secrets: no real invoice, funds or production key was ever
involved. The regenerated sample's secrets have never existed in any commit or
file. If the review requires eliminating the older synthetic vectors from
history, that is a separate, explicitly approved history-rewrite operation; it
was not done here.

Secret caveat: all keys, blindings and proof nonces are generated at runtime
from the CSPRNG; none is stored in the repo or in `artifacts.json`. Never reuse
those values in production (reusing a proof nonce with a different challenge
leaks the witness).

`PRIVATE_EQUALITY_VERIFIED` is not `SAFE`.
