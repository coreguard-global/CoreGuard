# VF-CG-02-R2 received freeze set — validation record

Status: INTAKE VALIDATED ONLY. The original evaluation remains
`NOT_EVALUATED`. No Vaultfire signature, expected outcome, approval,
partnership, investment, paid pilot or production authority is claimed.

## Received files (raw bytes, hashed before parsing)

Stored byte-for-byte at
`examples/vaultfire-model-a-eval-v1/r2/intake/vaultfire-2027-01-01/`.

| File | Bytes | Raw-byte SHA-256 | Matches stated pin |
|---|---:|---|---|
| `receiver-expectations.json` | 2035 | `sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527` | yes |
| `a07-supplement.json` | 605 | `sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966` | yes |
| `r2-run-manifest.json` | 1083 | `sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1` | yes |
| `signer-contract.json` | 1213 | `sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d` | yes |

The files are not reserialized. The worksheet was generated from these exact
bytes.

## Checks completed

- Raw-byte SHA-256 and byte length verified for all four files before JSON
  parsing.
- Receiver, A07 supplement and run manifest validated against the strict R2
  schemas and the `/4` receiver schema.
- Receiver fixture identity and issuer/key set are distinct from the original
  receiver; the R2 consumed replay digest is disjoint from the original
  receiver's consumed list.
- A07 and A07b were recomputed from the receiver and supplement: the A07
  structured replay digest equals the supplement field and the receiver's
  consumed entry; A07b is distinct and not consumed.
- Signer contract matches the receiver's ACTIVE Ed25519 issuer and kid. The
  raw 32-byte public key hashes to
  `sha256:0ad2ca8a9c8d33e9d062b4906ff00411c6cc9e1be2002700f173f64f4e0aca76`.
  `private_key_transfer` is `false`; the stated signer role cannot authorize
  payment, custody, escrow, execution or settlement.
- Upstream revision manifest at commit
  `670c5c9a1eacb851ee0b2377360e47f69fb1ca65` hashes to
  `sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61`;
  all 23 manifest-listed files match their raw-byte pins at that commit.
- Baseline manifest pin matches
  `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff`.
  Case mapping pin matches
  `sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb`;
  the mapping contains all 34 unique case IDs.
- Unsigned payload worksheet generated with `pipeline.mjs worksheet` and the
  R2 flags: 33 entries, all `READY`, no `A13` entry, `complete: true`. A13 has
  no attestation entry and no commitment entry; it stays in the 34-case report
  and comparison as the missing-attestation negative case (evaluated `HOLD` /
  `ISSUER_ATTESTATION_MISSING`).
  Worksheet SHA-256:
  `sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc`.
- Regression test:
  `test/integrations/vaultfire-model-a-eval-v1-r2.test.mjs` checks these
  pins, contract bindings, upstream 23 files and the worksheet digest.

## Acceptance checklist (honest status)

| # | Item | Status |
|---:|---|---|
| 1 | Verify the four raw-byte hashes on the original files | DONE |
| 2 | Run R2 schema validation | DONE |
| 3 | Verify upstream revision manifest and its 23 files | DONE |
| 4 | Re-derive A07 and A07b with CoreGuard code | DONE |
| 5 | Verify replay separation from the original experiment | DONE |
| 6 | Verify issuer, public key and role | DONE |
| 7 | Verify baseline and 34-case mapping | DONE |
| 8 | Create worksheet from 33 READY entries with A13 unsigned (no attestation or commitment entry; stays in the 34-case report and comparison as `HOLD` / `ISSUER_ATTESTATION_MISSING`) | DONE |
| 9 | Compare canonical bytes and SHA-256 with the other side | PARTIAL — CoreGuard's computed pins match the four stated pins; the worksheet pin above is ready for Vaultfire to compare |
| 10 | Receive and verify signatures without transferring the private key | BLOCKED — no signed attestation file has been supplied |
| 11 | Run JavaScript, Python and Go | BLOCKED — requires signed attestations for the evidence package; this environment also has no Go toolchain |
| 12 | Compare the 34 decisions with independent expectations | BLOCKED — Vaultfire's expected outcomes have not been supplied |
| 13 | Freeze reports and the final result | BLOCKED — steps 10-12 are incomplete |

Do not mark steps 10-13 complete until their inputs exist and the commands
actually run. Any mismatch stops the handoff.
