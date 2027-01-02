# ALLIANCE-002 — CoreGuard CG-CS/1 Key Custody and KMS Boundary

Status: boundary note for the synthetic Contract Snapshot reference. It is not a
production key-management design, not an HSM/KMS integration, and not an audit or
certification.

## What the reference does

`examples/contract-snapshot-assurance/assurance.mjs` uses synthetic Ed25519 keys
generated for the harness. Evidence envelopes (payment confirmation, settlement
confirmation, fulfillment authorization, execution receipt, reconciliation) are
signed by role keys and verified against a pinned in-memory registry.

The reference establishes only that:

- A valid signature from a registered role key is required.
- Each evidence kind accepts only its permitted signer role.
- Settlement evidence must use a different key and source identity than the
  payment confirmation.
- Authorization and execution receipts are bound to the contract, report,
  amount, currency, payee, and operation digest.
- An execution receipt must match the authorization digest and action hash.

## What the reference does not provide

- No HSM, cloud KMS, hardware token, or non-exportable key custody.
- No key ceremony, backup, split knowledge, dual control, or disaster recovery.
- No production key rotation, revocation propagation, or key-status feed.
- No remote signing service boundary, mTLS, or signing-policy enforcement in a
  separate trust domain.
- No protection against a host that already holds the private key or can read
  process memory.
- No external timestamp authority or hardware-backed attestation for keys.
- No independent verification that a real payment provider, settlement source,
  or report executor actually controls the key it claims to use.

## Production boundary BeyondGlobal would need to define

Before any real integration, the parties must agree in writing:

1. Which real identity (organization, system, or role) owns each signing key.
2. Whether private keys live in an HSM/KMS, a remote signing service, or another
   controlled boundary, and which algorithm and key sizes are allowed.
3. How key ids and public keys are pinned, distributed, rotated, and revoked,
   including how a revoked or compromised key is refused at verification time.
4. Which payload fields and canonicalization each signer is authorized to assert,
   and the exact separation between payment confirmation, settlement
   confirmation, authorization, execution, and reconciliation keys.
5. How signing requests are authenticated and audited, and who can approve a
   rotation or revocation.
6. What evidence proves the executor side effect happened, and how
   reconciliation evidence is authenticated.
7. What operational controls, monitoring, incident response, and third-party
   assessment apply.

## Boundary statement

`VERIFIED != SAFE`, and `UNKNOWN` is never success. The synthetic registry proves
signature binding inside the reference only. It does not prove production key
custody, key ownership, settlement truth, or that an external system behaves as
claimed. Managed KMS/HSM operation remains an open gap until BeyondGlobal defines
the interface and real custody is implemented and independently tested.
