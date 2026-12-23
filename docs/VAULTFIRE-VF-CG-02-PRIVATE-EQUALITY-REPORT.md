# Vaultfire x CoreGuard - VF-CG-02 private invoice equality report

**Fixture:** VF-CG-02 (built from the VF-CG-01 invoice values) | **Status:** executed and independently re-verifiable offline | **Date:** 2026-12-23
**Synthetic:** yes | **Network:** offline | **Funds / wallets / keys:** none

## 1. The question and the three gaps in VF-CG-01

Vaultfire's question was:

> Can a third party tell whether the exact invoice a human approved is the one
> an agent acted on, without seeing the invoice itself?

VF-CG-01 established approval-to-execution data binding and drift detection.
It left three gaps, recorded in its own report:

1. **No privacy-preserving equality proof.** A plain canonical digest binds the
   invoice but reveals it, and a digest over guessable values can be checked by
   brute force. VF-CG-02 adds a non-interactive zero-knowledge equality proof
   over hidden commitments.
2. **No independent third-party verifier.** VF-CG-01's `verify.mjs` used
   CoreGuard's own `verifyConsent`/`verifyExecution`. VF-CG-02 adds
   `verify_independent.py`, a stdlib-only Python verifier that imports nothing
   from CoreGuard and carries its own group arithmetic, challenge recomputation
   and pure-Python Ed25519 verification.
3. **No approver identity or authority proof.** VF-CG-02 adds a pinned
   synthetic root that signs scope-limited authority grants to a named approver
   principal and a named executor principal; both statements are signed by the
   granted keys and bound into the proof transcript.

## 2. What VF-CG-02 does

The human approver and the executor each commit to the same hidden invoice
digest with secret blinding. The third party receives only:

- two Pedersen commitments and one Fiat-Shamir equality proof;
- two signed authority grants (root to approver, root to executor);
- one signed approval statement and one signed execution statement;
- public context: approval id, execution id, operation, epochs.

The third party never receives the withheld invoice fields (id, revision,
treasury, asset, amount, payee), the invoice digest, the blindings or the proof
nonces. Operation is public because it is the authority scope. The artifact is
checked to contain none of the withheld values or witness scalars.

Executed result on the committed artifact:

| Check | Result |
|---|---|
| Independent verifier on main bundle | `PRIVATE_EQUALITY_VERIFIED`, codes `[]` |
| Negative controls | 7/7 fail with their exact expected code |
| Generator determinism | byte-identical on re-run |
| Leak check | no withheld invoice value, digest, blinding or proof nonce in the artifact |
| Independent verifier imports | Python stdlib only (`base64`, `hashlib`, `json`, `os`, `re`, `sys`) |
| Pure-Python Ed25519 | accepts RFC 8032 test vector 1, rejects a one-bit mutation |

`artifacts.json` sha256: `c14277b41bac4aa8bf200aac0ab106c71402ee2c86acd948e90a722d29600616`.
`verify_independent.py` sha256: `978a6e54071ca6df5087ea024d43d4257fccb8cfe8379c5b86c582ffd7df86b9`.

## 3. Cryptographic construction

### 3.1 Hidden message and group

The hidden invoice is the same synthetic invoice used by VF-CG-01: invoice
`VF-CG-01`, revision `2`, treasury `T-4`, asset `TEST`, amount `4200` minor
units, operation `mock-prepare-payment`, payee `V-7` (or `V-8` for the
mismatch control). Its value is never in `artifacts.json`.

- `m = int(SHA-256(RFC 8785 canonical invoice), 16)`. Because `m < 2^256` and
  the subgroup order is 2047 bits, `m` is a valid exponent without reduction.
- Group: RFC 3526 2048-bit MODP group 14. `p` is a 2048-bit safe prime,
  `q = (p-1)/2` is prime (2047 bits), so the quadratic-residue subgroup has
  prime order `q`.
- `g = 4`. `h` is the first value different from 1 among
  `x^2 mod p` where `x = SHA-512("CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1:" +
  counter) mod p`, counter from 0. The artifact records `g`, `h`, `p` and the
  derivation; `log_g(h)` is unknown, which is what makes the commitment
  binding under the discrete-log assumption.

### 3.2 Pedersen commitments

The approver computes `C_a = g^m h^r_a mod p` and the executor computes
`C_e = g^m h^r_e mod p` with independent secret blindings `r_a`, `r_e` in
`[1, q-1]`. Pedersen commitments are perfectly hiding: for any `m`, every group
element is equally likely as a commitment given a uniform blinding. They are
binding under the discrete-log assumption in the RFC 3526 group.

### 3.3 Equality proof (Fiat-Shamir Schnorr)

The prover wants to show knowledge of `(m, r_a, r_e)` such that
`C_a = g^m h^r_a` and `C_e = g^m h^r_e` for the same `m`, and nothing else.

1. Pick random `k_m, k_a, k_e` in `[0, q-1]`.
2. `A_a = g^k_m h^k_a mod p`, `A_e = g^k_m h^k_e mod p`.
3. Challenge
   `c = SHA-256("CoreGuard/Vaultfire/VF-CG-02/EQ/v1" | group id | "SHA-256" |
   g | h | C_a | C_e | approvalDigest | executionDigest | A_a | A_e)`.
4. Responses `s_m = k_m + c*m mod q`, `s_a = k_a + c*r_a mod q`,
   `s_e = k_e + c*r_e mod q`.

The verifier recomputes from the responses:
`A_a' = g^s_m h^s_a C_a^{-c}`, `A_e' = g^s_m h^s_e C_e^{-c}`, recomputes `c'`
with the same transcript and accepts only if `c' == c`, both commitments are in
the prime-order subgroup, and all scalars are in range.

- Completeness: an honest prover always satisfies both equations.
- Soundness: two different accepting responses for the same commitment yield
  the witness by extraction; if `C_a` and `C_e` commit to different messages,
  no responses satisfy both equations except by breaking discrete log.
- Zero knowledge: the proof values `(c, s_m, s_a, s_e)` can be simulated for
  any challenge without knowing `m` (choose responses, set `A` from them, then
  program the random oracle); the transcript reveals no information about `m`
  beyond the statement that the two commitments open to the same message.
- Fiat-Shamir challenge size is 256 bits, so the soundness error is `2^-256`
  in the random-oracle model. Group 14 gives about 110-bit classical security
  per RFC 3526 guidance; production can swap in a larger group or a prime-order
  curve without changing the protocol shape.
- The transcript binds both statement digests, so the approval and execution
  statements, and through their `authorityGrantDigest` fields the grants,
  cannot be replaced without invalidating the proof.
- The mismatch control is the direct negative proof: approved and executed
  invoices differ (`V-7` vs `V-8`), both statements and grants are validly
  signed, but the prover can answer for only one message value, so the
  verifier returns `EQUALITY_PROOF_INVALID`.

Deterministic fixture caveat: in `run.mjs`, keys, blindings and proof nonces
are fixed public test vectors so the artifact reproduces byte for byte. In
production, blindings and nonces must come from a CSPRNG; reusing a proof
nonce under a different challenge reveals the witness.

## 4. Independent third-party verifier

`examples/vaultfire-vf-cg-02-private-equality/verify_independent.py`:

- single file, Python 3 stdlib only; imports `base64`, `hashlib`, `json`, `os`,
  `re`, `sys`; no network calls, no pip dependencies, no CoreGuard imports;
- embeds the RFC 3526 group prime and derives `h` itself from the public seed;
- reimplements canonical JSON for signed bodies, statement and grant digests,
  Fiat-Shamir challenge recomputation, subgroup membership and proof equations;
- implements RFC 8032 Ed25519 point decoding, addition, doubling, scalar
  multiplication and verification in pure Python; checked against RFC 8032 test
  vector 1 (valid accepted, one-bit mutation rejected);
- pins the treasury root public key
  `d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737` out of band;
- checks the main bundle and all seven committed negative controls; exits 0
  only when the bundle is `PRIVATE_EQUALITY_VERIFIED` and every control fails
  with its exact expected code list.

The verifier does not read the generator and does not need to trust CoreGuard
code. It trusts its own pinned root key, the standard primitives and the
artifact bytes.

## 5. Approver identity and authority

The authority chain is:

1. **Root pin.** The verifier has the treasury root public key built in
   (`PINNED_ROOT_PUBLIC_KEY_HEX`). The artifact carries the same key and key id
   `sha256:10ba682c8ad13513971e8b56881aab8bd702bb807796eca81932c735a94d6e6d`.
   A different root produces `TRUST_ROOT_MISMATCH`.
2. **Grants.** The root signs two Ed25519 grants over canonical bodies:
   approver: `human:vf-operator-7`, role `TREASURY_APPROVER`, key
   `sha256:1325b850c2871916eae203f0efc3c8987f64e5e3cdb27679e6d1fa97808357e6`,
   scope operation `mock-prepare-payment`, window `[1799280000, 1799280900]`;
   executor: `agent:vaultfire-mock-agent`, role `PAYMENT_PREPARER`, key
   `sha256:6c8f8607dbe87077a62a2990ce07d94aaf749df76f87b98eb786a6d10f030765`,
   same scope and window.
3. **Approval statement.** Signed by the approver key; includes `approvalId`,
   `executionId`, operation, commitment `C_a`, the approved executor public key,
   grant id and grant digest, epoch `1799280000`, signer principal and role.
4. **Execution statement.** Signed by the executor key; includes the same ids
   and operation, commitment `C_e`, its grant id and digest, epoch
   `1799280060`, signer principal and role.
5. **Binding checks in the verifier:** grant signatures against the pinned
   root; statement signatures against their own signer keys; approver signer
   key equals the grant subject key (`AUTHORITY_KEY_MISMATCH` otherwise);
   executor signer key equals the grant subject key and equals the approval's
   `approvedExecutorPublicKeyHex` (`EXECUTOR_NOT_APPROVED` otherwise); principal
   and role match the grants; grant ids and body digests match the statements;
   both epochs are inside both grant windows and execution is not before
   approval; profile, approval id, execution id and operation agree; operation
   matches grant scope.

What this establishes: a pinned authority key authorized the named approver
principal and executor principal, for this operation and window, and the
actions were signed by exactly those keys with the executor key approved by
the approver.

What this does not establish: that `human:vf-operator-7` is a specific natural
person. A grant binds a key to a declared principal string. Real-world
identity needs an external identity authority (for example an organisational
IdP, passkey attestation, or signed onboarding record), and the root pin needs
a real distribution channel outside this fixture. Here the root is a synthetic
offline key compiled into the verifier for reproducibility.

## 6. Negative controls

Each control ships as a complete bundle in `artifacts.json` and is run by
`verify_independent.py`.

| Control | What is wrong | Expected code | Actual (measured) |
|---|---|---|---|
| `tampered_proof_response` | one proof response incremented | `EQUALITY_PROOF_INVALID` | `EQUALITY_PROOF_INVALID` |
| `mismatched_invoice_commitment` | approved and executed invoices differ; all signatures and grants valid | `EQUALITY_PROOF_INVALID` | `EQUALITY_PROOF_INVALID` |
| `tampered_approval_signature` | one bit of approval signature flipped | `APPROVAL_SIGNATURE_INVALID` | `APPROVAL_SIGNATURE_INVALID` |
| `tampered_execution_signature` | one bit of execution signature flipped | `EXECUTION_SIGNATURE_INVALID` | `EXECUTION_SIGNATURE_INVALID` |
| `tampered_grant_signature` | one bit of root grant signature flipped | `GRANT_SIGNATURE_INVALID` | `GRANT_SIGNATURE_INVALID` |
| `rogue_approver_key` | approval validly signed by a rogue key claiming the approver principal | `AUTHORITY_KEY_MISMATCH` | `AUTHORITY_KEY_MISMATCH` |
| `expired_authority` | all signatures and proof valid; both epochs one second past grant window | `AUTHORITY_EXPIRED` | `AUTHORITY_EXPIRED` |

The controls isolate failures: each returns exactly one code, so a pass cannot
come from an unrelated error.

## 7. Privacy analysis

Disclosed in the artifact: group parameters, two commitments, one proof,
three signed records plus two grants, and public context (ids, operation,
epochs, principal names, roles, keys, grant window).

Not disclosed: invoice id, revision, treasury, asset, amount, payee, the
invoice digest and all blindings/nonces. The operation string appears in public
context because it is the authority scope. The generator's leak check fails
closed if any withheld value or witness scalar would be written.

What a third party learns: that the same hidden message is behind both
commitments; that the named principals were authorized and signed; when the
approval and execution occurred within the grant window. It learns nothing
about the hidden invoice from the commitments and proof alone, assuming the
discrete-log assumption and the random-oracle model for Fiat-Shamir.

Limits: the fixture's deterministic test keys and nonces are public; they are
for reproducibility only. A verifier also cannot prove that the hidden invoice
is what a human actually saw on a screen; it proves the approved commitment
and acted-on commitment are equal. Display integrity and real-world identity
are separate problems.

## 8. Boundaries and production path

Standing boundary: this is a synthetic offline conformance exercise built from
values proposed by Vaultfire. No data, code, endpoint or message was exchanged
with Vaultfire. It is not a live integration, a bilateral interoperability
test, a review, an endorsement, or a commercial commitment. `VERIFIED` is not
`SAFE`.

To turn the construction into a production capability, the remaining work is
explicit:

- replace fixed test seeds, blindings and nonces with a CSPRNG and keep
  private keys in an HSM or secure hardware;
- distribute the authority root pin and key-status/revocation data through an
  organisational trust channel with rotation;
- bind `human:...` principals to real identity through an IDP or passkey
  attestation, and bind what the user sees in the approval UI to the commitment
  they sign;
- add a zero-knowledge range proof or selective disclosure for policy limits
  that depend on hidden values (for example maximum amount), since the equality
  proof intentionally hides the amount;
- enforce single use across systems with a shared consumption log or anchored
  registry; this fixture proves neither global nor cross-system single use;
- keep delivery, settlement and rail evidence as separate gates; a receipt or
  proof says nothing about delivery or money movement;
- consider a larger group or a prime-order curve for higher security margins;
  the protocol shape is unchanged.

## 9. Reproduce

- Regenerate the artifact: `node examples/vaultfire-vf-cg-02-private-equality/run.mjs`
- Verify independently: `python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py`
- Run the tests: `node --test test/integrations/vaultfire-vf-cg-02.test.mjs`

The generator rewrites `artifacts.json` byte-identically. The verifier needs no
account, no key, no network, no funds and no CoreGuard code.
