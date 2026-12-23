# VF-CG-02 - private invoice equality with approver authority (Vaultfire x CoreGuard)

Synthetic offline conformance fixture built from the VF-CG-01 invoice values.
It closes the three gaps left open by VF-CG-01 for the Vaultfire question:

> Can a third party tell whether the exact invoice a human approved is the one
> an agent acted on, without seeing the invoice itself?

No data, code, endpoint or message is exchanged with Vaultfire. This is not a
live integration, not a Vaultfire review, endorsement or pilot. No network, no
wallets, no funds, no broadcast.

## The three gaps this closes

| Gap in VF-CG-01 | VF-CG-02 mechanism | Verified by |
|---|---|---|
| Canonical digest binds bytes but reveals the invoice; no equality proof | Two Pedersen commitments to the hidden invoice digest plus a Fiat-Shamir Schnorr proof that both open to the same message | `verify_independent.py` recomputes the challenge and both equations; the withheld invoice values and the digest are absent from the artifact |
| Re-verifier used CoreGuard's own implementation | `verify_independent.py` is stdlib-only Python importing nothing from CoreGuard, with its own RFC 3526 arithmetic, Fiat-Shamir challenge, canonical JSON and pure-Python RFC 8032 Ed25519 verification | Runs on `artifacts.json`; Ed25519 implementation checked against RFC 8032 test vector 1 |
| Approver identity and authority not shown | Pinned synthetic root signs scope-limited grants to a named approver principal and a named executor principal; approval and execution statements are signed by those keys and bound into the proof transcript | Independent verifier checks root pin, signatures, roles, principals, approved executor key, grant digests, scope and time windows |

## Files

- `run.mjs` - deterministic generator; holds the hidden invoice, keys, blindings and proof nonces, and writes `artifacts.json`. Its leak check fails if withheld invoice values or witness scalars would be written.
- `verify_independent.py` - independent third-party verifier (Python 3, stdlib only, no CoreGuard imports, no network, no pip installs).
- `artifacts.json` - committed evidence: public context, two grants, approval and execution statements, equality proof, negative controls, boundaries. No withheld invoice value (id, revision, treasury, asset, amount, payee) or invoice digest is in this file. Operation is public because it is the authority scope.
- `README.md` - this file.

Report: `docs/VAULTFIRE-VF-CG-02-PRIVATE-EQUALITY-REPORT.md`.

## Run

    node examples/vaultfire-vf-cg-02-private-equality/run.mjs
    python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py

Current measured result: bundle `PRIVATE_EQUALITY_VERIFIED` with 0 codes;
7/7 negative controls fail with their exact expected code; generator output is
byte-identical on re-run (`artifacts.json` sha256
`c14277b41bac4aa8bf200aac0ab106c71402ee2c86acd948e90a722d29600616`).

## Construction in brief

- Hidden message `m`: SHA-256 of the RFC 8785 canonical invoice, read as an
  integer below `q`. It never leaves the generator.
- Group: RFC 3526 2048-bit MODP group 14 (`p` safe prime, order `q = (p-1)/2`,
  2047 bits). `g = 4`; `h` is the first non-1 square of
  `SHA-512("CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1:" + counter)` mod `p`,
  so `log_g(h)` is unknown.
- Commitments: `C_a = g^m h^r_a` (approver) and `C_e = g^m h^r_e` (executor)
  with independent secret blindings. Pedersen commitments are perfectly hiding
  and binding under the discrete-log assumption.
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
- Authority: a synthetic treasury root key, pinned out of band in
  `verify_independent.py`, signs one grant for `human:vf-operator-7`
  (`TREASURY_APPROVER`) and one for `agent:vaultfire-mock-agent`
  (`PAYMENT_PREPARER`) with operation scope and a 900-second validity window.
  The execution signer must equal the approver's declared
  `approvedExecutorPublicKeyHex`.

## Negative controls (each must fail with one exact code)

| Control | What is wrong | Expected code |
|---|---|---|
| `tampered_proof_response` | one proof response changed | `EQUALITY_PROOF_INVALID` |
| `mismatched_invoice_commitment` | approved and executed invoices differ; signatures and grants are valid but no equality proof exists | `EQUALITY_PROOF_INVALID` |
| `tampered_approval_signature` | one bit of the approver signature flipped | `APPROVAL_SIGNATURE_INVALID` |
| `tampered_execution_signature` | one bit of the executor signature flipped | `EXECUTION_SIGNATURE_INVALID` |
| `tampered_grant_signature` | one bit of the root signature on a grant flipped | `GRANT_SIGNATURE_INVALID` |
| `rogue_approver_key` | valid approval signed by a rogue key claiming the approver principal; the pinned grant names another key | `AUTHORITY_KEY_MISMATCH` |
| `expired_authority` | all signatures and proof valid, both epochs one second past the grant window | `AUTHORITY_EXPIRED` |

## What this proves and what it does not

Proves, for this synthetic fixture, offline: the two commitments open to the
same hidden invoice digest; the approval and execution are signed by keys
authorized by the pinned synthetic root for the named principals and
operation; the execution key is the one the approval named; both events fall
inside the grant window and are ordered; the statements are bound into the
proof; changing any of those fails with a named code.

Does not prove: that `human:vf-operator-7` is a real unique natural person (a
grant binds a key to a declared principal; real identity needs an external
identity/attestation authority); that the root pin was distributed through a
real organisational channel (here it is a synthetic key compiled into the
verifier); that hidden invoice fields satisfy policy limits such as a maximum
amount (that needs a separate range proof or selective disclosure); single use
across systems; delivery or settlement; that the merchant was honest.

Deterministic test caveat: all keys, blindings and proof nonces are fixed
public test vectors so the artifact reproduces byte for byte. Never reuse
them in production; production requires a CSPRNG for blindings and nonces
(reusing a proof nonce with a different challenge leaks the witness).

`PRIVATE_EQUALITY_VERIFIED` is not `SAFE`.
