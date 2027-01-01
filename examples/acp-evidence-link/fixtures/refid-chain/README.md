# Synthetic refId-chain fixtures (ACP #340)

Unsigned and signed synthetic test data for CoreGuard
`CG-ACP-340-DIGEST-BASIS/1`. Not issued by Prokura.

## Unsigned baseline

No signatures are claimed; the unsigned fixture stays exactly as reviewed.

- `chain-export.json` carries two records: `dec-acp340-chain-0001` (`kind: "pay"`,
  `decision: "allow"`, 24.00 USD) and `exec-acp340-chain-0001`
  (`kind: "execution"`) whose `refId` resolves to the decision record.
- `vector-refid-chain.json` is an `acp-evidence-links/v1` shaped vector whose
  `evidence.record_digest` is SHA-256 over the exact carried bytes of
  `chain-export.json` (`exact-wire-bytes`). Its `receipt_id` is the internal
  execution record hash (no `sha256:` prefix), which `resolveNachweisExport`
  resolves through the VAR/1 §8 chain.
- Both records' `hash` fields recompute with `CG-PROFILE-NACHWEIS/2`
  `recordHash` from the package in this repository.

## Signed companion

`chain-export-signed.json` carries the same two records (same ids, `refId` and
recomputing `hash` values), with throwaway TEST-key Ed25519 signatures added.
No private key is kept in the repository.

- `server` is the synthetic test did:key
  `did:key:z6Mkfwh3TyDA9xVTdruMGRYTMED3vhVJxANDcfRp6Rbm8quc`.
- Each record's `signature` is over its raw 32-byte `hash` value.
- The export `proof` is over JCS(body without `proof`).
- `vector-refid-chain-signed.json` pins that test key and cites the SHA-256 of
the exact signed file bytes (`sha256:97eb03285efcc61eba05db963404123ca3c46eb93f30be942b63fb0286a1485a`).
It also records the unsigned companion digest for the independence check.

Signature rows are separate from digest rows. The unsigned fixture returns
`NOT_CLAIMED` (never `VALID`); the signed companion returns `VALID` only under
the separately pinned test key from `vector-refid-chain-signed.json`; a
different pinned key returns `KEY_NOT_PINNED`; no pin at all returns
`VALID_UNPINNED` (`ok: false`, never accepted); a pin taken from the export's
own bytes returns `KEY_NOT_PINNED` with `key_pin: "NOT_SEPARATE"` (`ok: false`)
even when the key matches and the crypto checks pass; a tampered signature
returns `INVALID`. The runner also emits `independence.rows` keeping the digest
and signature axes separate. A valid signature does not show that a receiver
held the cited `record_digest`, and a matching digest does not show a signature
is valid.

Run the rows offline:

```text
node examples/acp-evidence-link/run-digest-basis.mjs
node --test test/integrations/acp-340-digest-basis.test.mjs
```

Boundary: offline consistency only; signatures are checked against a throwaway
pinned test key with no key validity window, rotation, revocation, mandate
credential or gate check. `VERIFIED != SAFE`; `PASS != SAFE`.
