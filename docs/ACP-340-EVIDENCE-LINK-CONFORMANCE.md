# ACP #340 evidence-link conformance wording

Status: discussion draft for
`agentic-commerce-protocol/agentic-commerce-protocol#340`, following StevenMih's
five planned changes in comment `8073859010`, 1OF1Research's request for
conformance wording in comment `8075152837`, and taheri-h's review in comment
`8077479703`.

The goal is wording a SEP can adopt without naming a record format, a clock or a
witness service. The extension stays format-neutral; profiles carry the
format-specific details.

## Proposed normative text

```text
Conformance

1. Record digest and profile hashes
   evidence.record_digest MUST be the SHA-256 digest of the exact carried octets
   of the referenced record: the bytes as sent, stored and presented. A verifier
   MUST recompute the digest over those bytes and MUST reject a mismatch. It MUST
   NOT re-canonicalize, re-serialize, re-sign or normalize the record before
   hashing. When a record format defines its own identifier or hash over canonical
   JSON, a field array or another basis, that value retains its own name and
   definition. A profile for that format MUST state how the format's identifier
   or hash relates to evidence.record_digest.

2. Refusals and denials with no order
   A buyer-side DENY or a refused complete creates no order and no webhook.
   evidence.deal_id and evidence.record_digest MAY appear on the checkout session,
   including on a refused complete response, so that a refused attempt stays tied
   to the same deal. A verifier MUST NOT treat a linked checkout session without
   an order as settled, and MUST reject a deal_id mismatch when the field appears
   on both the session and the evidence.

3. Omission and chain ordering
   An order event or record MAY carry optional event_seq and prev_record_digest,
   scoped to a deal_id. These two fields show a gap inside a presented chain:
   a missing sequence number or a broken previous-record link. They do not show
   that the chain is complete. A reviewer may treat a chain as complete up to
   record N only when someone other than the producer held the digest of N, or of
   a later record, before the dispute. This extension names no such party and
   requires none.

4. Authorization comparison
   A conforming verifier MUST perform both duties:
   (a) verify the integrity of the referenced evidence record by recomputing
       evidence.record_digest over the exact carried octets;
   (b) resolve the approved terms associated with the checkout session, check
       evidence.terms_digest when present according to the session profile, and
       compare the settled line's amount and asset with the approved terms.
   The verifier MUST reject any material mismatch in amount or asset even when
   every digest recomputes correctly. A matching digest proves that the
   referenced bytes are unchanged. It does not prove that the settled amount or
   asset is the approved amount or asset. evidence.terms_digest supplies the
   approved-terms reference; it does not replace the comparison.

5. Key rotation and offline review
   A digest link does not state whether the signing key was valid when the record
   was produced. A reviewer working offline needs the record format, or a dated
   copy of the key set, to answer that question.

6. Extension boundary
   This extension defines evidence.record_digest, evidence.deal_id,
   evidence.terms_digest, and the optional event_seq and prev_record_digest
   fields. It does not name a record format, a clock or a witness service.
```

## Why this shape

1OF1Research asked for wording that makes the approved-terms comparison part of
conformance rather than a habit some verifiers keep. Paragraph 4 states that as
a MUST with two named duties, and paragraph 1 keeps the digest rule exact so two
verifiers cannot cite different values for one carried record without naming
what they hashed.

Paragraph 3 uses the omission statement from babyblueviper1 that StevenMih
planned to adopt nearly as written: the fields reveal a gap, never completeness.
Paragraph 2 keeps refused attempts tied to the deal while keeping "no order"
distinct from "settled". Paragraph 5 keeps key-validity checks with the record
format instead of turning a digest link into a time claim.

## Worked profile and runnable check

```text
node examples/acp-evidence-link/run-record-link.mjs
```

This example fixes a small worked profile for the demo record. The SEP itself
leaves the terms-commitment encoding to the session profile; the demo reuses
`CG-ACP-EVIDENCE-LINK/APPROVED-TERMS/1` from the earlier fourth-input artifact.

| Case | Condition | Verdict | Key fields |
|---|---|---|---|
| 1 | carried octets match; settled line matches approved | `CONFORMANT` | `record_digest_matches: true`, `terms_digest_matches: true`, `settled_line_matches_approved: true` |
| 2 | same record re-serialized compactly | `REJECTED_RECORD_DIGEST_MISMATCH` | `record_digest_matches: false` |
| 3 | digests match; settled amount `22900` vs approved `12900` | `REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED` | `record_digest_matches: true`, `terms_digest_matches: true`, `settled_line_matches_approved: false` |
| 4 | `record_digest` matches; `terms_digest` differs from session terms | `REJECTED_TERMS_DIGEST_MISMATCH` | `record_digest_matches: true`, `terms_digest_matches: false` |
| 5 | refused complete with `deal_id` + `record_digest`, no order | `REFUSED_SESSION_LINK_RETAINED` | `no_order: true`, `deal_id_matches: true`, `ok: false` |
| 6 | presented chain `event_seq` 1 then 3 | gap detected | `gap_detected: true`, `completeness_proven: false` |
| 7 | contiguous presented chain `event_seq` 1 then 2 | chain consistent | `gap_detected: false`, `completeness_proven: false` |

Case 3 is the central pair: `record_digest` and `terms_digest` both recompute,
and verification still rejects because `settled_line.amount_minor` differs from
the approved amount. Case 2 shows why `record_digest` hashes exact carried
octets: the same record re-serialized has a different value. Case 6 and case 7
show a gap inside a presented chain, while even a contiguous chain still reports
`completeness_proven: false`.

Measured values from the run:

```text
approved_terms_digest            sha256:24c3cd5be822185ed78e3383fd8d0b7548635a38eadfa9f54f9bb1f0ba069d15
format_internal_id               sha256:a9deab5b19088022b50098a04ae409352127ee6d456ecb955467691b9d91a6a2
carried_record_digest            sha256:51b95cd2586450ed457ab26ba606ac420d0dd83242a5fcb267c67ab3d5356b56
compact_reserialized_digest      sha256:e1ff5741108a25385972dd9bf7cbe64782755d3de08567b24f6c9b26e067ce4c
changed_amount_record_digest     sha256:32c62dc667abe212b837e678f3d1f85329a8d6106f4d2878b4f5ddc1f35eb92d
```

The three values for the same record are deliberately different and carry
different names: the carried-octet digest in `evidence.record_digest`, the
format-internal id, and the digest after compact re-serialization. Naming the
basis avoids the confusion described in
[`ACP-340-EVIDENCE-DIGEST-MAPPING.md`](./ACP-340-EVIDENCE-DIGEST-MAPPING.md).

## Files

- Checker: `examples/acp-evidence-link/record-link.mjs`.
- Runnable demo: `examples/acp-evidence-link/run-record-link.mjs`.
- Tests: `test/integrations/acp-evidence-record-link.test.mjs`.
- Profile bridge for VAR/1 and nachweis/v1: `examples/acp-evidence-link/profile-link.mjs`,
  with runnable demo `examples/acp-evidence-link/run-profile-record-link.mjs`
  and tests `test/integrations/acp-evidence-profile-link.test.mjs`. Run it with
  `node examples/acp-evidence-link/run-profile-record-link.mjs` to see the
  carried `record_digest` and the profile internal id/hash side by side.
- Earlier synthetic-field counterexample:
  [`ACP-340-EVIDENCE-LINK-FOURTH-INPUT.md`](./ACP-340-EVIDENCE-LINK-FOURTH-INPUT.md).
- Carried-octet mapping for VAR/1 and nachweis/v1:
  [`ACP-340-EVIDENCE-DIGEST-MAPPING.md`](./ACP-340-EVIDENCE-DIGEST-MAPPING.md).

## Boundary

Caller-supplied, synthetic fixtures only. No live checkout session, no
production record format, no network, no signer, no clock and no witness service.
The checker does not claim any endorsement, partnership, funding or adoption.
`VERIFIED != SAFE`; `PASS != SAFE`.
