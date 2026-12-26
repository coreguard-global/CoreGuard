# ACP #340 `evidence.record_digest` mapping: VAR/1 and nachweis/v1

Status: discussion note for `agentic-commerce-protocol/agentic-commerce-protocol#340`,
filed after the note in comment `7986374545` (taheri-h / Prokura).

## Rule

`evidence.record_digest` is **SHA-256 over the exact carried octets** of the
record: the bytes as sent, stored and presented. Do not re-canonicalize,
re-serialize, re-sign or normalize them before hashing. A profile's own record
id or record hash is a separate value and stays defined by that profile.

This note does not ask for a schema change. It records, for the two formats the
offline baseline runs, how the carried-octet digest and the profile-internal
digest relate so two verifiers do not cite different values for one event
without saying which value they are citing.

## Mapping

| Profile | Carried record | `evidence.record_digest` (SHA-256 of exact carried octets) | Profile-internal id/hash | Basis of the internal value |
|---|---|---|---|---|
| VAR/1 | `examples/var1-offline-assurance/fixtures/var1-receipt.json` (1,499 bytes) | `5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00` | receipt id `urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00` | SHA-256 over the canonical receipt envelope bytes, recomputed from the parsed receipt |
| VAR/1 (inner subject) | receipt body carried inside the envelope | not `evidence.record_digest` | `body_digest=sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90` | SHA-256 of the canonical body, named by `attestation.subject.digest` |
| nachweis/v1 | `test/fixtures/nachweis/demo-allow-reduced.json` (14,819 bytes, reduced public demo export) | `cd0d57a1599b4e2ab188e5863e13f81e7d8492c79f3cb74faf58c6dfe708176b` | execution record hash `3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b`; record id `01M8C9B7AAHJBZ2CQJ2F708YGN` | SHA-256 over the canonical field array `[prevHash, intent, decision, reasons, railRef, createdAt, rest]`, recomputed from fields |

## What to quote when both exist

1. For the link from an ACP order event to a record, put the carried-octet
   digest in `evidence.record_digest`. That is the value a holder can recompute
   with `sha256sum` over the file they were given.
2. If a comment or report cites the profile-internal value, name it as
   `receipt_id` (VAR/1), `body_digest` (VAR/1 attestation subject) or
   `record hash` (nachweis/v1), next to the same `deal_id`.
3. For VAR/1, the carried fixture here is stored canonical, so the carried
   SHA-256 and the internal `receipt_id` hex happen to be equal. They are still
   different rules. Pretty-printing or re-serializing the same receipt changes
   the carried-octet digest and does not change `receipt_id` or `body_digest`.
4. For nachweis/v1, the internal record hash is computed over fields, not over
   the carried JSON text, as Prokura confirmed in comment `7986374545`. The
   carried-octet digest of the same record is the hash of the bytes actually
   carried; both can be cited, with their names.

## Checked against the record-link tool

The rule is executable in `examples/acp-evidence-link/profile-link.mjs`. It runs
the VAR/1 profile check (`inspectReceipt` with the verifier's own intent) or
the nachweis/v1 profile check (`resolveNachweisExport`) on the committed
fixture, computes `evidence.record_digest` over the exact carried bytes with
`computeRecordDigest`, maps the execution fields to `settled_line`, and calls
`verifyRecordLink` for the approval comparison.

```text
node examples/acp-evidence-link/run-profile-record-link.mjs
```

| Profile | Carried bytes | `evidence.record_digest` | Internal value | Result |
|---|---|---|---|---|
| VAR/1 | canonical fixture bytes | `sha256:5ef76492...cdb00` | `receipt_id` `urn:sha256:5ef76492...cdb00` (same hex, different name and rule) | `CONFORMANT`, profile `VERIFIED` |
| VAR/1 | same receipt pretty-printed | `sha256:7fc5e299...ba52` | `receipt_id` unchanged | `CONFORMANT` with the pretty digest; quoting the canonical digest gives `REJECTED_RECORD_DIGEST_MISMATCH` |
| VAR/1 | tampered `total_minor` (13900) | `sha256:634be01d...6e3b` | `receipt_id` unchanged; `body_digest` no longer matches | link `CONFORMANT`, profile `VERIFICATION_FAILED`, combined `REJECTED_PROFILE_CHECK` |
| nachweis/v1 | exact record octets sliced from the export | `sha256:4bde2fc3...6172` | record id `01M8C9B7AAHJBZ2CQJ2F708YGN`; record hash `sha256:3cbb6b2c...36e6b` | `CONFORMANT`, profile ok; quoting the record hash gives `REJECTED_RECORD_DIGEST_MISMATCH` |
| nachweis/v1 | compact re-serialization of the record | `sha256:14556d4d...0ae2` | record hash unchanged | `CONFORMANT` with the compact digest |

The measured values for the same records:

```text
VAR/1 internal receipt_id          urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00
VAR/1 carried canonical digest     sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00
VAR/1 carried pretty digest        sha256:7fc5e299deba6ba319b17fe7597cf752d9077ff4d34af9f67ef95d219622ba52
VAR/1 body_digest                  sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90
nachweis/v1 record id              01M8C9B7AAHJBZ2CQJ2F708YGN
nachweis/v1 internal record hash    sha256:3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b
nachweis/v1 carried record octets  sha256:4bde2fc3c11c1cae7ebcf426b8e45f05bd2e36ea7c60190e01865a8938ee6172
nachweis/v1 carried compact        sha256:14556d4da1bde2a33e51a3c2bde63a625064f7e85fae8aaed89dbcebff760ae2
nachweis/v1 whole export file      sha256:cd0d57a1599b4e2ab188e5863e13f81e7d8492c79f3cb74faf58c6dfe708176b
```

For nachweis/v1 the carried record octets are the exact slice of the record
object inside `test/fixtures/nachweis/demo-allow-reduced.json`, taken from the
source text without re-serializing. For VAR/1 the stored fixture is already
canonical, which is why the carried digest and the internal `receipt_id` hex
match; pretty-printing the same receipt splits the two values while the profile
check still reports `VERIFIED`.

Tests: `test/integrations/acp-evidence-profile-link.test.mjs`. The bridge keeps
offline consistency only: no signature trust outside the pinned key, no clock,
no gate, no delivery, no settlement. `VERIFIED != SAFE`; `PASS != SAFE`.

## Reproduce

```text
sha256sum examples/var1-offline-assurance/fixtures/var1-receipt.json
sha256sum test/fixtures/nachweis/demo-allow-reduced.json
node examples/var1-offline-assurance/run.mjs
node examples/acp-evidence-link/run-profile-record-link.mjs
```

The baseline report in `examples/var1-offline-assurance/baseline.json` also
carries the recomputed VAR/1 receipt id and body digest. The complete
`test/fixtures/nachweis/demo-allow-reduced.json` values above are unchanged from
the Prokura public demo; the note in `assurance.mjs` records the source commit
`eecab7b86ed5f1b66ed40837866602cc8537ed29` and Apache-2.0 licence.
