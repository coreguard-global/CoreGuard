# Reply draft — VF-CG-02-R2 four-file freeze confirmed

Draft for the account owner to send from their own account. It claims no
partnership, investment, endorsement, funding or customer relationship.

---

Hi Big Homie,

Happy New Year. I went through all four files exactly as you sent them — raw bytes first, before parsing anything. All four pins match:

- `receiver-expectations.json` (2,035 bytes) — `881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527`
- `a07-supplement.json` (605 bytes) — `b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966`
- `r2-run-manifest.json` (1,083 bytes) — `d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1`
- `signer-contract.json` (1,213 bytes) — `d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d`

I also rechecked the upstream revision manifest at commit `670c5c9a1eacb851ee0b2377360e47f69fb1ca65` (`sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61`) and all 23 files it lists, along with the frozen baseline, the 34-case mapping and the original receiver. Those three stay byte-identical, and the original evaluation stays `NOT_EVALUATED`. The R2 fixture identity, issuer/key and consumed replay digest are cleanly separate from the original.

A07, A07b and the signer contract check out independently:

- `vf-r2-fictional-consumed-handoff-831` hashes to `sha256:a92da161328d8e0f71d538eaca30773e5aad37aa7b1c811f221aafedc8124c50`, which is exactly the consumed replay entry in your R2 receiver.
- A07b uses `vf-r2-synthetic-reviewer-17|VF-CG-R2-RX-5821|4|vf-r2-fictional-consumed-handoff-831` and hashes to `sha256:0020e5e1036d6ad8f36b4f08b8e4f4689099ad4dfa7ec97677431fe8d39328dc` — distinct, and outside the consumed set.
- The signer contract matches your active receiver issuer and raw Ed25519 key (`public_key_raw_sha256` = `sha256:0ad2ca8a9c8d33e9d062b4906ff00411c6cc9e1be2002700f173f64f4e0aca76`), with `private_key_transfer: false`.

One commit is the final reference, so there is nothing ambiguous to track: `c862ead689539cde95f131a29984376482d5ddff` on `main` (PR #394). The earlier commits you may have seen are simply its ancestors — `71ed32a5` (PR #388, worksheet command and strict Base64 checks) and `670c5c9a` (R2 sidecar layer and fixture contract). Nothing was rewritten, and the worksheet pin below has not moved.

Everything is on `main` under [`examples/vaultfire-model-a-r2-fixture/`](https://github.com/coreguard-global/CoreGuard/tree/main/examples/vaultfire-model-a-r2-fixture), with a short status page in `STATUS.md`. The four-file set is frozen from my side:

- Freeze record: `sha256:9b3dae9211fdc4017395b7856532577b45168bf24c3b3db2809ed56e04afa30c`
- Worksheet: 21,982 bytes, `sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc`
- Payload commitment file: `sha256:fcc6ec2fd9786c51235258ce3792572f74e6bdc4f409616279bf117b0f046755`
- Payload set digest: `sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330`

Three things I added so you can check my derivation without waiting for the payloads. First, the verifier does not just trust the worksheet hash — it re-runs the pinned `pipeline.mjs` from your four inputs in a clean temp directory and requires byte-identical output. Second, `payload-commitment.json` carries one digest per payload computed with the repo's strict RFC 8785 (JCS) canonicalizer — UTF-16 key order, ECMAScript number serialization, minimal escaping, lone surrogates rejected — and that canonicalizer is checked against RFC 8785 reference vectors. Your nine-field payloads use only strings and integers, and each of the 33 is tested to produce exactly the bytes the signature check will verify. Third, the set digest is not a concatenation of those digests: it is one SHA-256 over a domain-separated JCS document (`coreguard.vf-model-a.r2-payload-set/1` with the receiver, mapping and revision pins, `A13` marked `UNSIGNED_BY_DESIGN`, and the 33 entries in worksheet order). The full derivation and a short re-derivation snippet are in `COMMITMENT.md` in the same folder. Compare those 33 digests and the set digest against your withheld derivation whenever you are ready. `A13` has no attestation entry and no commitment entry; it stays in the 34-case report and comparison as the missing-attestation negative case (evaluated `HOLD` / `ISSUER_ATTESTATION_MISSING`), never dropped.

To be precise about where we stand: the inputs are frozen, the worksheet is derived and committed, and that is all. Nothing is signed yet, nothing is evaluated, and there is no comparison until you supply the signed file. I am deliberately not attaching the payloads in this message, so your derivation stays independent. Once you confirm this freeze and that you have privately derived, signed and committed to your withheld signature bundle, I will send the full worksheet. You verify the hash and the 33 canonical digests against your own derivation, sign the exact payloads, and return the signed fictional attestation JSON plus its raw-byte SHA-256. Then I run the evidence build, the freeze, JavaScript/Python/Go parity and independent reproduction, and compare only after the freeze digest is recorded. For the expected-outcome table, the runner hashes your file at intake without parsing or logging it, re-checks that pin right before compare, locks the verified bytes inside the run directory, and compares only that locked copy — so a change after commitment is detected instead of silently accepted. If anything mismatches, we stop the handoff, as agreed.

And if R2 comes back clean and reproducible, I would like to use that result as the base for a written pilot scope with your team: one outcome, acceptance criteria, and a named owner on each side, so your founder has something concrete to approve instead of a vague proposal. No commitment from you on that today — first let's finish R2 the disciplined way.

I appreciate the care on your side. This is the cleanest way to make the result hold up when someone else looks at it.

Best,
Eslam Hesham
Founder, CoreGuard Global
