# VF-CG-02-R2 run checklist (incoming signed attestations)

Use this checklist when Vaultfire sends the signed fictional attestations and,
after the freeze digest is shared, its expected-outcome table. All values are
pinned in `freeze-set.json` and checked by `verify-r2-set.mjs`.

## 1. Frozen inputs (must match before any parse)

| Item | Bytes | SHA-256 |
|---|---:|---|
| `receiver-expectations.json` | 2,035 | `sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527` |
| `a07-supplement.json` | 605 | `sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966` |
| `r2-run-manifest.json` | 1,083 | `sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1` |
| `signer-contract.json` | 1,213 | `sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d` |

## 2. Frozen surrounding pins

| Item | SHA-256 |
|---|---|
| Freeze set record (3,808 B) | `sha256:9b3dae9211fdc4017395b7856532577b45168bf24c3b3db2809ed56e04afa30c` |
| Upstream revision manifest (23 files, commit `670c5c9a…`) | `sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61` |
| Frozen baseline manifest | `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff` |
| 34-case mapping | `sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb` |
| Original receiver (lineage only) | `sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6` |

## 3. Worksheet and canonical commitment

| Item | Bytes | SHA-256 |
|---|---:|---|
| `unsigned-payload-worksheet.json` | 21,982 | `sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc` |
| `payload-commitment.json` | 6,092 | `sha256:fcc6ec2fd9786c51235258ce3792572f74e6bdc4f409616279bf117b0f046755` |
| Payload set digest (33 payloads) | — | `sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330` |

A13 is `UNSIGNED_BY_DESIGN`: it has no attestation entry and no commitment
entry, and it is not in the payload list or set entries. It stays in the
34-case report and comparison as the missing-attestation negative case
(evaluated `HOLD` / `ISSUER_ATTESTATION_MISSING`); never delete its row. The exact
derivation of both digest levels is in `COMMITMENT.md` (RFC 8785 JCS,
domain-separated schema `coreguard.vf-model-a.r2-payload-set/1`, worksheet
order, no digest concatenation).

## 4. Signer binding

- Issuer: `vf-r2-synthetic-review-issuer-1`
- Key ID: `vf-r2-test-ed25519-1`
- Algorithm: `Ed25519`
- Public key raw SHA-256: `sha256:0ad2ca8a9c8d33e9d062b4906ff00411c6cc9e1be2002700f173f64f4e0aca76`
- `private_key_transfer: false`
- A07 preimage: `vf-r2-fictional-consumed-handoff-831` → structured replay digest `sha256:a92da161328d8e0f71d538eaca30773e5aad37aa7b1c811f221aafedc8124c50` (consumed)
- A07b handoff id: `vf-r2-synthetic-reviewer-17|VF-CG-R2-RX-5821|4|vf-r2-fictional-consumed-handoff-831` → digest `sha256:0020e5e1036d6ad8f36b4f08b8e4f4689099ad4dfa7ec97677431fe8d39328dc` (distinct)

## 5. Incoming files from Vaultfire

- [ ] Signed fictional attestations JSON: **raw-byte SHA-256 received out of band** and matches the file byte-for-byte. Do not reserialize it.
- [ ] Attestations contain exactly 33 entries (all mapped case IDs except `A13`), Ed25519, strict standard Base64 signatures, no expected-outcome keys.
- [ ] Expected-outcome table JSON: raw-byte SHA-256 received out of band and matches. Use it **only** in the compare step, never before the freeze digest is recorded. The runner hashes it at intake (no parse, no log), re-checks the pin immediately before compare, locks the verified bytes to `expected-outcomes.locked.json`, and compares only that copy.
- [ ] `expected.receiver_fixture_sha256` equals `sha256:881ef97e…cb4527` (R2 receiver). The original receiver pin is not accepted.

## 6. Run the ready script

```text
node examples/vaultfire-model-a-r2-fixture/run-r2-evaluation.mjs \
  --attestations <signed-attestations.json> \
  --attestations-sha256 sha256:<raw-byte pin from Vaultfire> \
  --expected-outcomes <expected-outcomes.json> \
  --expected-outcomes-sha256 sha256:<raw-byte pin from Vaultfire> \
  --out-dir <new empty directory>
```

Optional: `--python <python3 path>` and `--go <go path>`; set `REQUIRE_GO=1`
when Go must be mandatory. `--check-set` validates the frozen set and prints
the checklist without incoming files.

The script stops on the first failure and records what completed. It writes:

- `evidence/evidence-package.json` + `.sha256`
- `freeze/freeze-manifest.json` + `.sha256` and `freeze/outputs/report.json`
- `freeze-share.json` (freeze digest, written before compare)
- `expected-outcomes.locked.json` (pin-verified copy; compare reads only this)
- `comparison-report.json` (only if compare ran)
- `r2-evaluation-run.json` (pins, layers, artifact hashes; no expected-outcome content)

CI runs this shape in `.github/workflows/ci.yml` job `r2-validate`: set verify,
`--check-set`, and both R2 test files with Go installed and `REQUIRE_GO=1`, so
a missing Go toolchain fails the job instead of being skipped.

## 7. What must be true at the end

- [ ] Every hash above matched before parsing.
- [ ] `verify-r2-set.mjs` printed `R2 FREEZE SET: OK ... reproducible=true`.
- [ ] Evidence has 34 cases; A13 present with no attestation and no commitment entry, evaluated `HOLD` / `ISSUER_ATTESTATION_MISSING`, and stays visible in the 34-case report and comparison (never dropped).
- [ ] Freeze parity executed `javascript+python+go` (Go mandatory for the external run).
- [ ] `verify --rerun` printed `REPRODUCED: report bytes identical (parity javascript+python+go)` and `FREEZE VERIFIED`.
- [ ] Compare ran only after `freeze-share.json` was written.
- [ ] Compare result is interpreted per layer: `ALL_MATCH` (exit 0), mismatches kept visible (exit 1), or invalid/binding mismatch (exit 2).
- [ ] No claim of payment, approval, escrow, settlement, partnership, funding or production authority is made from this synthetic run.
