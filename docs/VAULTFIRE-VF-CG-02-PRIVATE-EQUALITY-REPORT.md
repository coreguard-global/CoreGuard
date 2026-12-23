# Vaultfire x CoreGuard - VF-CG-02 private invoice equality report

**Fixture:** VF-CG-02 (hidden invoice generated at runtime from the CSPRNG) | **Status:** executed and independently re-verifiable offline | **Date:** 2026-12-23
**Synthetic:** yes | **Network:** offline | **Funds / wallets / keys:** none

**Revision note (same day, after external review).** The first committed sample
derived the Ed25519 key seeds, the hidden invoice, the Pedersen blindings and
the Fiat-Shamir nonces from fixed labels in public source, so the committed
sample did not demonstrate secrecy against a reader of the repository. This
revision removes every deterministic secret path: the generator uses only the
CSPRNG at runtime; the root public key is published as a separate
`trust-anchor.json`; a second verifier using OpenSSL was added; the negative
control set grew from 7 to 11; malformed-input and UNKNOWN/reuse gate tests
were added. This report states exactly what is proven and what is still not.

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
   CoreGuard's own `verifyConsent`/`verifyExecution`. VF-CG-02 adds two
   independent verifiers that import nothing from CoreGuard.
3. **No approver identity or authority proof.** VF-CG-02 adds a synthetic root
   that signs scope-limited authority grants to a named approver principal and
   a named executor principal; both statements are signed by the granted keys
   and bound into the proof transcript.

## 2. What VF-CG-02 does

The human approver and the executor each commit to the same hidden invoice
digest with secret blinding. The third party receives only:

- two Pedersen commitments and one Fiat-Shamir equality proof;
- two signed authority grants (root to approver, root to executor);
- one signed approval statement and one signed execution statement;
- the public trust anchor (root public key only);
- public context: approval id, execution id, operation, epochs.

The third party never receives the withheld invoice fields (id, revision,
treasury, asset, amount, payee), the invoice digest, the blindings, the proof
nonces or any private key. Operation is public because it is the authority
scope. The artifact and anchor are checked to contain none of the withheld
values or witness scalars.

Executed result on the committed artifact:

| Check | Result |
|---|---|
| Independent Python verifier on main bundle | `PRIVATE_EQUALITY_VERIFIED`, codes `[]` |
| Independent Node/OpenSSL verifier on main bundle | `PRIVATE_EQUALITY_VERIFIED`, codes `[]` |
| Verifier agreement | identical bundle, codes, control outcomes and anchor digest |
| Negative controls | 11/11 fail with their exact expected code on both verifiers |
| Generator secrets | fresh CSPRNG sample per run; keys, invoice, blindings and proof nonces are not stored in the repo or artifact |
| Leak check | no withheld invoice value, digest, blinding, nonce or private key in the artifact or anchor |
| Malformed-input suite | 12 mutations plus invalid JSON fail closed as managed errors on both verifiers, no crash |
| Python verifier imports | Python stdlib only (`base64`, `hashlib`, `json`, `os`, `re`, `sys`) |
| Node verifier imports | Node built-ins only (`node:crypto`, `node:fs`, `node:path`, `node:url`) |
| Ed25519 checks | Python pure implementation and OpenSSL both accept RFC 8032 test vector 1 and reject a one-bit mutation |
| Execution gate | `ALLOW` only for clean verified + unused approval id; `UNKNOWN` and reuse are `HOLD` |

Committed hashes:

- `artifacts.json` sha256:
  `28248e82efb909272c63b88c408cfb8711d563e3601678ad4ad8e894dc28c4e0`
- `trust-anchor.json` sha256:
  `7cb22704692c0a68c856fa6bbe5b94e76df880a1d3b1b045668a2fa1868e1aee`
- `verify_independent.py` sha256:
  `db0ef87ba288f2e5fe6031640a2b48de9d775f91be4b3eadd9cc1879e2914c7e`
- `verify_independent_openssl.mjs` sha256:
  `f2be9bfdde5b8b8c60e534394dff41293f885de34a0af33d7574b21e5d46accf`
- `run.mjs` sha256:
  `ecc042a86ff7b7d62068c63ca87e9bfb7070f80510cdc095d94abb76cee2d2d2`
- `gate.mjs` sha256:
  `531f0c0b6c4bf8c1398f87b14e100215b06c42eb22522b1a595d2905c0526b9f`

## 3. Privacy correction: what changed and what history still holds

### 3.1 Runtime secrets only

`run.mjs` no longer imports `seededKey` and contains no `scalar(label, seed)`
helper, no fixed seed strings and no fixed invoice values. Each run calls:

- `generateKeyPairSync("ed25519")` for four independent keys (root, approver,
  agent, rogue control);
- `randomBytes` for the hidden invoice fields, CSPRNG scalars for both Pedersen
  blindings and all three proof nonces.

The private keys, hidden invoice, invoice digest, blindings and nonces exist
only in process memory during a run. They are not written to `artifacts.json`,
`trust-anchor.json` or any other file. The generator's leak check fails closed
if any withheld invoice value or witness scalar would be serialized.

### 3.2 Public trust anchor

The root public key (and only the public key and key id) is written to
`trust-anchor.json`. Both verifiers load that file by default from the
artifact's directory (or `--trust PATH`), require the schema and key id to be
consistent, and compare the artifact's `trust.root` section and the grant
issuer against the anchor. A missing, mismatched or tampered anchor fails with
`TRUST_ROOT_MISMATCH`. This keeps the trust root pinned out of band relative to
the artifact while allowing a fresh synthetic root for each regenerated sample.

### 3.3 Git history honesty

The first VF-CG-02 commit in public history contains the earlier deterministic
synthetic sample: fixed label-derived key seeds, a fixed invoice (invoice id
`VF-CG-01`, revision 2, treasury `T-4`, asset `TEST`, amount `4200`, payees
`V-7`/`V-8`) and label-derived blindings and proof nonces. Those values are
synthetic test vectors, never real secrets: no real invoice, fund, wallet or
production key was involved. They remain in immutable public history because no
history rewrite was performed. The regenerated sample's secrets were generated
from the CSPRNG and have never appeared in any file or commit. Removing the
older synthetic vectors from history requires an explicit, separately approved
history rewrite and force-push; it is not done silently here.

Deterministic test vectors are not part of the public privacy proof. The only
fixed vector used is the public RFC 8032 Ed25519 standard test vector.

## 4. Cryptographic construction

### 4.1 Hidden message and group

The hidden invoice is generated at runtime from the CSPRNG: invoiceId,
revision, treasury, asset, amount and payee are random per run. Its value is
never in `artifacts.json` or any public file.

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

### 4.2 Pedersen commitments

The approver computes `C_a = g^m h^r_a mod p` and the executor computes
`C_e = g^m h^r_e mod p` with independent CSPRNG blindings `r_a`, `r_e` in
`[1, q-1]`. Pedersen commitments are perfectly hiding: for any `m`, every group
element is equally likely as a commitment given a uniform blinding. They are
binding under the discrete-log assumption in the RFC 3526 group.

### 4.3 Equality proof (Fiat-Shamir Schnorr)

The prover shows knowledge of `(m, r_a, r_e)` such that
`C_a = g^m h^r_a` and `C_e = g^m h^r_e` for the same `m`, and nothing else.

1. Pick random `k_m, k_a, k_e` from the CSPRNG in `[1, q-1]`.
2. `A_a = g^k_m h^k_a mod p`, `A_e = g^k_m h^k_e mod p`.
3. Challenge
   `c = SHA-256("CoreGuard/Vaultfire/VF-CG-02/EQ/v1" | group id | "SHA-256" |
   g | h | C_a | C_e | approvalDigest | executionDigest | A_a | A_e)`.
4. Responses `s_m = k_m + c*m mod q`, `s_a = k_a + c*r_a mod q`,
   `s_e = k_e + c*r_e mod q`.

The verifiers recompute from the responses:
`A_a' = g^s_m h^s_a C_a^{-c}`, `A_e' = g^s_m h^s_e C_e^{-c}`, recompute `c'`
with the same transcript and accept only if `c' == c`, both commitments are in
the prime-order subgroup, and all scalars are in range.

- Completeness: an honest prover always satisfies both equations.
- Soundness: two different accepting responses for the same commitment yield
  the witness by extraction; if `C_a` and `C_e` commit to different messages,
  no responses satisfy both equations except by breaking discrete log.
- Zero knowledge: the proof values `(c, s_m, s_a, s_e)` can be simulated for
  any challenge without knowing `m`; the transcript reveals no information
  about `m` beyond the statement that both commitments open to the same
  message.
- Fiat-Shamir challenge size is 256 bits, so the soundness error is `2^-256`
  in the random-oracle model. Group 14 gives about 110-bit classical security
  per RFC 3526 guidance; production can swap in a larger group or a prime-order
  curve without changing the protocol shape.
- The transcript binds both statement digests, so the approval and execution
  statements, and through their `authorityGrantDigest` fields the grants,
  cannot be replaced without invalidating the proof.
- The mismatch control is the direct negative proof: approved and executed
  invoices differ (two distinct CSPRNG payees), both statements and grants are
  validly signed, but the prover can answer for only one message value, so the
  verifiers return `EQUALITY_PROOF_INVALID`.

## 5. Two independent verifiers

### 5.1 Python stdlib verifier

`examples/vaultfire-vf-cg-02-private-equality/verify_independent.py`:

- single file, Python 3 stdlib only; imports `base64`, `hashlib`, `json`, `os`,
  `re`, `sys`; no network calls, no pip dependencies, no CoreGuard imports;
- embeds the RFC 3526 group prime and derives `h` itself from the public seed;
- reimplements canonical JSON for signed bodies, statement and grant digests,
  Fiat-Shamir challenge recomputation, subgroup membership and proof equations;
- implements RFC 8032 Ed25519 point decoding, addition, doubling, scalar
  multiplication and verification in pure Python; checked against RFC 8032 test
  vector 1 (valid accepted, one-bit mutation rejected);
- loads and validates `trust-anchor.json`;
- checks the main bundle and all eleven committed negative controls; exits 0
  only when the bundle is `PRIVATE_EQUALITY_VERIFIED` and every control fails
  with its exact expected code list.

### 5.2 Node/OpenSSL verifier

`examples/vaultfire-vf-cg-02-private-equality/verify_independent_openssl.mjs`:

- imports only `node:crypto`, `node:fs`, `node:path`, `node:url`; no CoreGuard
  imports, no child processes, no dynamic imports;
- has its own group arithmetic, canonical JSON, digest and proof verification;
- verifies Ed25519 signatures through OpenSSL (`node:crypto`), a mature library
  implementation rather than the hand-written Python curve code;
- loads the same public trust anchor and applies the same validation rules and
  named codes;
- produces the same bundle outcome, codes, control outcomes and anchor hash as
  the Python verifier on the committed artifact and on every malformed mutation
  tested.

### 5.3 What independent verification does and does not mean

Two independent implementations agreeing is strong evidence against
implementation error. It is not an external security audit. No external
cryptographer has reviewed this design or code yet. The review checklist and
sign-off template for such a review are in
`docs/VAULTFIRE-VF-CG-02-SECURITY-REVIEW-CHECKLIST.md`.

## 6. Approver identity and authority

The authority chain is:

1. **Root.** The treasury root public key is published in `trust-anchor.json`.
   The verifiers compare the artifact's trust section, the anchor and the grant
   issuer, and fail with `TRUST_ROOT_MISMATCH` on any mismatch.
2. **Grants.** The root signs two Ed25519 grants over canonical bodies:
   approver: `human:vf-operator-7`, role `TREASURY_APPROVER`, scope operation
   `mock-prepare-payment`, window `[1799280000, 1799280900]`;
   executor: `agent:vaultfire-mock-agent`, role `PAYMENT_PREPARER`, same scope
   and window.
3. **Approval statement.** Signed by the approver key; includes `approvalId`,
   `executionId`, operation, commitment `C_a`, the approved executor public key,
   grant id and grant digest, epoch `1799280000`, signer principal and role.
4. **Execution statement.** Signed by the executor key; includes the same ids
   and operation, commitment `C_e`, its grant id and digest, epoch `1799280060`,
   signer principal and role.
5. **Binding checks:** grant signatures against the anchored root; statement
   signatures against their own signer keys; approver signer key equals the
   grant subject key (`AUTHORITY_KEY_MISMATCH` otherwise); executor signer key
   equals the grant subject key and equals the approval's
   `approvedExecutorPublicKeyHex` (`EXECUTOR_NOT_APPROVED` otherwise); principal
   and role match the grants; grant ids and body digests match the statements;
   both epochs are inside both grant windows and execution is not before
   approval; profile, approval id, execution id and operation agree; operation
   matches grant scope.

What this establishes: an anchored authority key authorized the named approver
principal and executor principal, for this operation and window, and the
actions were signed by exactly those keys with the executor key approved by the
approver.

What this does not establish: that `human:vf-operator-7` is a specific natural
person. A grant binds a key to a declared principal string. Real-world identity
needs an external identity authority, and the root public key needs a real
distribution channel outside this fixture.

## 7. Negative controls and malformed-input coverage

Each control ships as a complete bundle in `artifacts.json` and is run by both
verifiers.

| Control | What is wrong | Expected code | Measured |
|---|---|---|---|
| `tampered_proof_response` | one proof response incremented | `EQUALITY_PROOF_INVALID` | exact on both |
| `mismatched_invoice_commitment` | approved and executed invoices differ; all signatures and grants valid | `EQUALITY_PROOF_INVALID` | exact on both |
| `tampered_approval_signature` | one bit of approval signature flipped | `APPROVAL_SIGNATURE_INVALID` | exact on both |
| `tampered_execution_signature` | one bit of execution signature flipped | `EXECUTION_SIGNATURE_INVALID` | exact on both |
| `tampered_grant_signature` | one bit of root grant signature flipped | `GRANT_SIGNATURE_INVALID` | exact on both |
| `rogue_approver_key` | approval validly signed by a rogue key claiming the approver principal | `AUTHORITY_KEY_MISMATCH` | exact on both |
| `expired_authority` | all signatures and proof valid; both epochs one second past grant window | `AUTHORITY_EXPIRED` | exact on both |
| `executor_not_approved` | approval names a different executor key than the execution signer | `EXECUTOR_NOT_APPROVED` | exact on both |
| `authority_scope_mismatch` | both statements name an operation outside the grant scope | `AUTHORITY_SCOPE_MISMATCH` | exact on both |
| `authority_not_yet_valid` | all signatures and proof valid; both epochs before the grant window | `AUTHORITY_NOT_YET_VALID` | exact on both |
| `time_order_inverted` | both epochs inside the window, execution dated before approval | `TIME_ORDER_INVALID` | exact on both |

The test file also mutates the artifact in 12 ways and feeds invalid JSON to
both verifiers: missing proof, unknown profile, non-hex commitment, identity
element commitment, non-subgroup commitment, out-of-range response, truncated
signature, invalid base64 signature, string epoch, missing grant subject, wrong
artifact trust root, missing controls list. Every case exits 1 with a managed
JSON failure and no stack trace. In addition, a tampered trust-anchor file is
rejected with `TRUST_ROOT_MISMATCH`.

## 8. Execution gate: UNKNOWN and local reuse

`gate.mjs` is a small reference policy used by the tests:

- `ALLOW` only when the verifier result is exactly
  `PRIVATE_EQUALITY_VERIFIED` with zero codes, the approval id is a non-empty
  string and that approval id is not in the local consumed set.
- `UNKNOWN`, missing, empty or unrecognised outcomes, missing codes or a
  malformed verifier result produce `HOLD` with `UNKNOWN_NOT_EXECUTABLE` or a
  named failure code. There is an explicit test that UNKNOWN never permits
  execution.
- A repeated approval id produces `HOLD` with `APPROVAL_REUSED`. The consumed
  set is in-process and local; global cross-system replay protection is NOT
  built in this sample.

## 9. Privacy analysis

Disclosed in the artifact: group parameters, two commitments, one proof, three
signed records plus two grants, the public trust anchor and the non-secret
public context (ids, operation, epochs, principal names, roles, keys, grant
window).

Not disclosed: invoice id, revision, treasury, asset, amount, payee, the
invoice digest, blindings, proof nonces and private keys. The operation string
appears in public context because it is the authority scope. The generator's
leak check fails closed if any withheld value or witness scalar would be
written.

What a third party learns: that the same hidden message is behind both
commitments; that the named principals were authorized and signed; when the
approval and execution occurred within the grant window. It learns nothing
about the hidden invoice from the commitments and proof alone, assuming the
discrete-log assumption and the random-oracle model for Fiat-Shamir, and
assuming the verifier compares against the published trust anchor.

Limits: a verifier cannot prove that the hidden invoice is what a human
actually saw on a screen; it proves the approved commitment and acted-on
commitment are equal. Display integrity, real-person identity, range policy
limits, global single use, delivery and settlement remain separate problems.

## 10. Remaining unresolved items after this revision

| Item | Status after this revision |
|---|---|
| Approval-to-execution equality without disclosing invoice | Prototype: corrected CSPRNG sample, two verifiers, 11 controls, malformed tests; external cryptographic review not yet performed |
| Independent verification without CoreGuard | Two independent implementations (Python stdlib; Node/OpenSSL) agreeing; not an external security audit |
| Approver key authority | Synthetic authority chain anchored by public root key; real-world key distribution external |
| Proves the key owner is a real human | Not proven; principal string is declared |
| Proves the user saw what they signed | Not proven; display binding needs separate work |
| Hidden amount policy limits | Not built; needs range proof or selective disclosure |
| Global single-use prevention | Not built; only local in-process gate demonstrated |
| Delivery and settlement | Out of scope |
| Actual Vaultfire integration | Not performed; joint test protocol prepared, not executed |
| Deterministic vectors outside public proof | Removed from current tree; older synthetic vectors remain in immutable git history, documented |

## 11. Next steps and related documents

- Security review checklist:
  `docs/VAULTFIRE-VF-CG-02-SECURITY-REVIEW-CHECKLIST.md` (review requested;
  not yet performed).
- Joint test with Vaultfire:
  `docs/VAULTFIRE-VF-CG-02-JOINT-TEST-PROTOCOL.md` (prepared; not executed
  with Vaultfire).
- Shared record shape:
  `examples/vaultfire-vf-cg-02-private-equality/wire-format-v1.schema.json`.
- Commercial follow-up:
  `commercial/vaultfire/JOINT-TEST-TERM-SHEET.md`,
  `commercial/vaultfire/OUTREACH-AND-COMMERCIAL-PATH.md`.
- Egypt founding, legal/operating budget and the USD 150,000 funding request:
  `commercial/founding/COREGUARD-EGYPT-FOUNDING-PACK.md`,
  `commercial/founding/BUDGET-150K.md`.

Standing boundary: this is a synthetic offline conformance exercise. No data,
code, endpoint or message was exchanged with Vaultfire. It is not a live
integration, a bilateral interoperability test, a review, an endorsement, or a
commercial commitment. `VERIFIED` is not `SAFE`.

## 12. Reproduce

Regenerate the artifact and public trust anchor:

    node examples/vaultfire-vf-cg-02-private-equality/run.mjs

Verify independently with either implementation:

    python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py
    node examples/vaultfire-vf-cg-02-private-equality/verify_independent_openssl.mjs

Run the focused test file:

    node --test test/integrations/vaultfire-vf-cg-02.test.mjs

Each run rewrites `artifacts.json` and `trust-anchor.json` with fresh CSPRNG
values. The verifiers need no account, no key, no network, no funds and no
CoreGuard code.
