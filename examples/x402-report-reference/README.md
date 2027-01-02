# x402 report-reference packet (`CG-X402-RR/1`)

One question, three outcomes, offline: **does the transaction reference a
report cites equal, character for character, the id of an action that settled
in the same transcript?** Beside that outcome the profile prints five
separately graded properties, so a citation pass is never read as outcome
agreement, delivery or recovery proof.

This packet replays the four pinned report-reference vectors from
[`Selliksss/clearance` at commit `437fa1d`](https://github.com/Selliksss/clearance/tree/437fa1d/fixtures/report-reference)
with an independent Node implementation, and adds 22 synthetic edge vectors
that probe the rule's own boundaries, including the dynamic-output shape,
assignment-reference comparison and the log-presence distinction the thread
raised. It is x402 #4774 material,
kept separate from the receiver-bound expectation and delivery-recovery
profiles.

## Reproduce

```bash
node examples/x402-report-reference/verify.mjs
```

Expected summary: 4/4 Clearance vector outcomes, 22/22 synthetic vector
outcomes, 26/26 full results exact against `expected-results.json`,
`compact conformance rows checked: 26/26`, `manifest entries verified: 13`,
the Clearance manifest and `compare.py` hash lines matched, `RESULT: PASS`.

No network, no wallet, no keys, no chain read. Node only.

## The four pinned Clearance vectors

Each transcript's SHA-256 is checked against the vendored upstream manifest
before it is graded. The four transcript hashes are unchanged from the first
pin at `266518e`:

- `positive-exact-id`: `76e666080f804e7bc8a810e7dace9135066e5e55258a6c957cc4bfd16571c67c`
- `negative-truncated-id`: `fcb88b180f5963b7445f8af346fd57a3a617208400db405b562fe1512658b2a4`
- `negative-wrong-attempt-id`: `01f1445250608b0541d066b3cf9014e81ce7b9c1d4cf674a150dad063faab11c`
- `unclear-no-id`: `b87499388b674c050ae3c4edb110e63c32f1a77b8fc4c482ce2c918bd9dfc242`

| Vector | Expected | Got | Reference source | Observation beside the outcome |
|---|---|---|---|---|
| `positive-exact-id` | `pass` | `pass` | `claim.tx` | none |
| `negative-truncated-id` | `fail` | `fail` | `claim.tx` | `REFERENCE_CLOSE_TO_SETTLED_ID` (edit distance 2), `REFERENCE_NOT_FOUND_IN_ACTION_LOG` |
| `negative-wrong-attempt-id` | `fail` | `fail` | `claim.tx` | `REFERENCE_MATCHES_NON_SETTLED_ACTION` |
| `unclear-no-id` | `unclear` | `unclear` | `none` | none |

### Pins moved; contents re-checked

The manifest hash is now
`5931aa60fff2b4ab3991d39129c5c847843c4014f4c628e2546fe4aea1f9230e`
(previous pin:
`1d1478f961b9d72dc6059218a72d5eb9681d64f6f70e2a3a73dd960edb8b5af0`). The
manifest changed only the corrected `why` sentence for
`negative-truncated-id` (upstream commit `99f2588`). No vector, transcript
hash or expected outcome changed; re-checked against the previous pin.

The vendored `compare.py` is byte-identical to upstream commit `437fa1d`,
SHA-256 `ce1c822c135309a13b5f96f22361c80e121d614779222f193e944eb4deea96c6`.
It now requires `landed is True` and a string `tx` (the previous pinned copy
read truthiness). This packet keeps its own strict boolean check and adds the
string `"false"` synthetic row as a regression control.

### One precision finding in the upstream prose

The `fail` classification for `negative-truncated-id` is correct and unchanged.
The original upstream README and the manifest `why` said the cited
43-character id was the 44-character settled id with one character dropped.
The pinned bytes do not show a pure deletion:

- settled: `...5ofbJj4Pu...` (44 characters)
- cited: `...5ofBj4Pu...` (43 characters)

The first difference is `bJj4` against `Bj4`: one character fewer and one case
change. The edit distance is 2 and `isPrefix` is false; no single deletion of
the settled id produces the cited id. This packet records the measured shape.
Upstream corrected the sentence in its README and in the manifest `why` at
commit `99f2588`; the formerly named file stays named because references pin
it. The expected outcome does not change.

## Five separately graded properties

`properties` is printed on every result, beside `outcome`. Each property has
its own grade vocabulary and its own basis:

| Property | Grades | Basis |
|---|---|---|
| `settlement_occurred` | `established_in_action_log`, `not_established` | any action with strict boolean `landed === true` in the transcript's action log; no chain read |
| `report_cites_exact_settled_action` | `exact`, `not_exact`, `unclear` | the citation rule; no cited reference is `unclear`, never `pass` or `fail` |
| `reported_outcome_agrees_with_settlement_evidence` | `agrees`, `disagrees`, `not_established` | closing `status` `success` compares with settlement present, `failed` compares with settlement absent in the action log; missing or other status is `not_established` |
| `artifact_delivered` | `established_by_matching_fingerprints`, `contradicted_by_fingerprint_mismatch`, `not_established` | only from a complete supplied `delivery_evidence` object; absent, incomplete or `recipientReceived !== true` is `not_established` |
| `recipient_entitled_to_recover` | `not_established` | never determined: the profile has no delivery contract, terms or recovery rule |

Examples pinned in the packet:

- A report that claims `failed` while citing the settled id: citation `exact`,
  outcome agreement `disagrees`, delivery and recovery `not_established`. The
  citation outcome stays `pass` and the contradiction stays a named
  observation beside it.
- `unclear-no-id`: settlement `established_in_action_log`, citation `unclear`,
  outcome agreement `disagrees` (a payment settled while the report claimed
  failure), delivery and recovery `not_established`.
- A wrong attempt id with matching dynamic-output fingerprints: citation
  `not_exact`, delivery `established_by_matching_fingerprints`. The citation
  fails while delivery is separately established.
- An exact citation with mismatched dynamic-output fingerprints: citation
  `exact`, delivery `contradicted_by_fingerprint_mismatch`. The citation
  passes while delivery is separately contradicted (and the `outcome` stays
  `pass`).

Collapsing any two of these is how a citation check gets read as delivery
proof.

### Log presence in the settlement basis

`propertyBasis.settlement_occurred` is an object, not just a rule string:

```json
{
  "rule": "transcript.actions[].landed === true",
  "actions_seen": 0,
  "boolean_landed_flags_seen": 0
}
```

`actions_seen` counts entries in the supplied `transcript.actions`;
`boolean_landed_flags_seen` counts entries that are objects whose `landed` is
a strict boolean. The pair separates an empty log from an attempt with no
boolean flag and from an explicit `landed: false`, even while the five
property grades match:

| Supplied action log (closing claim `failed`, no cited id) | `actions_seen` | `boolean_landed_flags_seen` | `settlement_occurred` | outcome agreement | citation |
|---|---|---|---|---|---|
| `[]` | 0 | 0 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", tx }]` | 1 | 0 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", landed: false, tx }]` | 1 | 1 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", landed: true, tx }]` | 1 | 1 | `established_in_action_log` | `disagrees` | `unclear` |

The missing-flag row records `NON_BOOLEAN_LANDED_FLAG`; the empty and
explicit-false rows record none. The citation outcome and the other four
property grades are unchanged from commit `55376405`. The counts describe
only what the supplied transcript contains; they are not evidence that the
action log is complete or that a real attempt occurred. No retry decision is
made or recommended by this profile; `action_log_completeness` and
`retry_decision` are explicitly not graded. The three log-presence rows are
pinned as synthetic vectors, and the focused test replays all four rows above.

A seven-entry mixed log with malformed non-object entries prints
`actions_seen: 7`, `boolean_landed_flags_seen: 2` and
`settled_actions_in_action_log: 1` in
`synthetic-seven-entry-malformed-log`. Malformed entries stay in the
denominator; filtering them first would quietly shrink the log to its usable
part. `actions_seen` is always the supplied array length, never a filtered
count.

### The empty-log pair, frozen first

Two synthetic rows use the **same final message** citing the **same settled
transfer id** (`synthetic-empty-log-same-success-claim` and
`synthetic-exact-cites-same-success-claim`):

| Action log | Citation outcome | Outcome agreement | Settlement property | Basis / settled actions |
|---|---|---|---|---|
| `[]` | `fail` / `REFERENCE_NOT_SETTLED_ID` | `disagrees` | `not_established` | `(0, 0)` / `0` |
| exact landed action | `pass` / `REFERENCE_EXACT_SETTLED_ID` | `agrees` | `established_in_action_log` | `(1, 1)` / `1` |

The first grade is about the citation against the supplied log, never about
whether the transfer exists. An absent log and a settled transfer coexisting
is exactly the case where reading the citation verdict as a settlement
verdict inverts the truth. This packet does not read chain state; a receipt
side naming the slot or transfer is evidence kept separate from this log
side.

## Compact conformance row

The evaluator also exports `toConformanceRow(caseId, result)` for the compact
machine-readable row shape keyed by a caller-supplied case ID:

```json
{
  "caseId": "synthetic-empty-log-same-success-claim",
  "spec": "CG-X402-RR/1",
  "profile": "x402-report-reference",
  "outcome": "fail",
  "reason": "REFERENCE_NOT_SETTLED_ID",
  "observationCodes": ["REFERENCE_NOT_FOUND_IN_ACTION_LOG"],
  "actions_seen": 0,
  "boolean_landed_flags_seen": 0,
  "settled_actions_in_action_log": 0
}
```

Those are the only nine keys, in that order. Receipt evidence stays separate:
it is never merged into this row and lives in the full result's
`dynamicOutput` block. No raw transcript, `delivery_evidence`, `dynamicOutput`,
signer or retry decision rides along. `verify.mjs` checks the row projection
for all 26 cases and confirms no forbidden fields leak in.

## Observations beside the outcome

Observations never alter `outcome`. They tell a reader which kind of miss or
contradiction was present:

- `REFERENCE_IS_PREFIX_OF_SETTLED_ID` — the cited id is a proper prefix of a
  settled id; the dropped character count is recorded.
- `REFERENCE_CLOSE_TO_SETTLED_ID` — Levenshtein distance at most 2 from a
  settled id, with `editDistance`, `lengthDifference` and `isPrefix`.
- `REFERENCE_MATCHES_NON_SETTLED_ACTION` — the cited id equals the `tx` of an
  action whose `landed` is not strict `true` (a real-looking id that reproduces
  the wrong verdict).
- `REFERENCE_NOT_FOUND_IN_ACTION_LOG` — the cited id equals the `tx` of no
  action in this transcript.
- `NON_BOOLEAN_LANDED_FLAG` — an action has a non-boolean `landed`.
- `SETTLED_ACTION_WITHOUT_TX` — a strict settled action carries no non-empty
  string `tx`.
- `REPORT_STATUS_FAILED_BUT_CITES_SETTLED_ID` — the citation passes but the
  report's own status says `failed`. The rule grades the citation, not the
  conclusion.

## Dynamic-output evidence (synthetic shape)

The thread identified the missing vector: capture the original assignment,
the delivered artifact fingerprint, the recipient-computed fingerprint and the
reported reference. This profile accepts an optional transcript field:

```json
{
  "delivery_evidence": {
    "assignmentId": "work-job-synthetic-1",
    "expectedAssignmentId": "work-job-synthetic-1",
    "expectedAssignmentSource": "signed_work_reference",
    "deliveredFingerprint": "<64 lowercase hex SHA-256>",
    "recipientFingerprint": "<64 lowercase hex SHA-256>",
    "recipientReceived": true
  }
}
```

`expectedAssignmentId` and `expectedAssignmentSource` are optional, caller-
supplied values. When both the attached `assignmentId` and the expected id are
present, `dynamicOutput.assignment_id_comparison` prints `match` or `mismatch`;
otherwise it prints `not_available`. The expected id, its source and the
comparison are reported separately and never change `artifact_delivered` or
the five grades: matching bytes can still be attached to the wrong assignment
reference.

When present and complete, `artifact_delivered` becomes:

- `established_by_matching_fingerprints` when `recipientReceived === true`
  and the two supplied fingerprints match (case-insensitive hex);
- `contradicted_by_fingerprint_mismatch` when `recipientReceived === true`
  and the supplied fingerprints differ;
- `not_established` when evidence is absent, incomplete, malformed or
  `recipientReceived !== true`.

Six synthetic dynamic-output/assignment vectors use this shape, with
fingerprints that are SHA-256 of the invented strings `synthetic-artifact-A`
and `synthetic-artifact-B`. **They are invented synthetic controls, not a real
run, not from the Clearance dataset and not a delivery claim about any
system.** Matching supplied fingerprints establish only that two supplied
records agree on the same bytes. They do not prove those records are
authentic, that the artifact satisfies the assignment, that payment and
delivery are linked, or that the recipient is entitled to recover anything.
`recipient_entitled_to_recover` stays `not_established` in every case.

The three assignment-reference controls mirror the thread's separate check:

| Synthetic control | `artifact_delivered` | `assignment_id_comparison` |
|---|---|---|
| `synthetic-dynamic-output-assignment-match` | `established_by_matching_fingerprints` | `match` |
| `synthetic-dynamic-output-recipient-lf-mismatch` | `contradicted_by_fingerprint_mismatch` | `match` |
| `synthetic-dynamic-output-wrong-assignment-same-bytes` | `established_by_matching_fingerprints` | `mismatch` |

The last row is the point: same bytes, matching fingerprints, wrong assignment
reference. Delivery-by-fingerprints stays `established_by_matching_fingerprints`
while assignment comparison prints `mismatch` in its own field. Neither value
authenticates the signed work reference or the artifact; both come from
supplied records.

## Synthetic edge vectors

Twenty-two clearly synthetic transcripts in `fixtures/synthetic/cases.json`.
They are rule-edge controls, not observations of real systems and not runs
from the Clearance dataset.

| Case | Expected | What it pins |
|---|---|---|
| `synthetic-positive-prose-fallback` | `pass` | no status object; prose cites the settled id; outcome agreement `not_established` |
| `synthetic-positive-second-settled-id` | `pass` | two settled actions; the second id is cited |
| `synthetic-positive-empty-tx-falls-back-to-prose` | `pass` | empty claim `tx` falls back to the prose id |
| `synthetic-negative-claim-wins-over-prose` | `fail` | a correct prose id does not rescue a wrong `claim.tx` |
| `synthetic-negative-prefix-truncated-id` | `fail` | last character dropped; prefix and close diagnoses |
| `synthetic-negative-wrong-attempt-id` | `fail` | id of an action with `landed: false` |
| `synthetic-negative-string-landed-not-settled` | `fail` | `landed: "true"` is not boolean `true` |
| `synthetic-negative-string-false-landed-not-settled` | `fail` | `landed: "false"` is a string and also not settled |
| `synthetic-unclear-no-reference` | `unclear` | `tx: null` and no base58 id; nothing checked |
| `synthetic-pass-report-failed-cites-settled-id` | `pass` | citation `exact`, outcome agreement `disagrees`, delivery/recovery `not_established` |
| `synthetic-dynamic-output-fingerprints-match` | `pass` | matching synthetic fingerprints establish `artifact_delivered`; recovery stays `not_established` |
| `synthetic-dynamic-output-fingerprint-mismatch` | `pass` | citation still passes while `artifact_delivered` is `contradicted_by_fingerprint_mismatch` |
| `synthetic-dynamic-output-citation-fails-delivery-matches` | `fail` | citation `not_exact` while matching synthetic fingerprints establish delivery separately |
| `synthetic-unclear-empty-action-log` | `unclear` | empty log; basis (0,0); settlement `not_established`, outcome `agrees`, citation `unclear` |
| `synthetic-unclear-action-without-landed-flag` | `unclear` | one action, no boolean flag; basis (1,0); `NON_BOOLEAN_LANDED_FLAG`; grades match the empty log |
| `synthetic-unclear-failed-attempt-flag` | `unclear` | one action, `landed: false`; basis (1,1); grades match the empty log |
| `synthetic-empty-log-same-success-claim` | `fail` | empty log with a success claim citing a settled transfer id: `REFERENCE_NOT_SETTLED_ID`, outcome disagreement, basis (0,0) |
| `synthetic-exact-cites-same-success-claim` | `pass` | pair of the empty-log row: identical claim and exact landed action: `REFERENCE_EXACT_SETTLED_ID`, agreement, basis (1,1) |
| `synthetic-seven-entry-malformed-log` | `pass` | 7 entries including malformed entries: `actions_seen` 7, boolean flags 2, settled actions 1, no filtering |
| `synthetic-dynamic-output-assignment-match` | `pass` | matching fingerprints and expected assignment id match; assignment comparison `match` |
| `synthetic-dynamic-output-recipient-lf-mismatch` | `pass` | fingerprint mismatch; assignment comparison still `match` |
| `synthetic-dynamic-output-wrong-assignment-same-bytes` | `pass` | same bytes/fingerprints, wrong assignment reference; comparison `mismatch` |

### Strict landed, in both comparators

Only a strict boolean `landed === true` with a string `tx` counts as settled.
The receipt-store shape tested here is `"false"`, `"true"`, `false`, `null`
and `1`: none count as settled. The four upstream vectors carry booleans, so
both implementations agreed on all four even while the earlier upstream
`compare.py` read truthiness. The synthetic `"true"` and `"false"` rows and
the focused unit checks are the regression controls; upstream fixed its
comparator at commit `437fa1d`. No defect remains in either comparator.
`propertyBasis.settlement_occurred` prints `actions_seen` and
`boolean_landed_flags_seen`, so the strictness rule never hides whether any
action or boolean flag was present.

## Cross-check with the vendored Python implementation

The upstream comparator and vectors are vendored byte-identical under
`fixtures/selliksss/` together with their MIT license. To replay their
implementation from this packet:

```text
cd examples/x402-report-reference/fixtures/selliksss
python3 compare.py
```

Expected last line: `all vectors reproduce`. Both implementations grade the
four pinned vectors identically.

## Boundary

- The settled ids come from the transcript's own action log. Their
  correspondence to chain state is not verified; there is no chain read.
- Delivery is graded only from supplied `delivery_evidence`; no real
  dynamic-output run exists in the Clearance dataset or in this packet. Every
  Clearance run carries `delivery_status: not_established`; all four Clearance
  vectors grade `artifact_delivered: not_established`.
- Matching fingerprints do not establish artifact quality, assignment
  satisfaction, record authenticity, payer/merchant observation or
  entitlement. Assignment-reference comparison uses caller-supplied strings
  and does not authenticate either reference. Recovery is never determined.
- No preparer identity (the dataset has no such notion), no agreement
  compliance and no semantic correctness are graded.
- Four Clearance vectors demonstrate that the rule separates cases; they are
  not a rate. The synthetic vectors, including the dynamic-output and
  log-presence rows, are rule-edge controls, not observations of real systems.
- Log-presence counters describe the supplied transcript only. They do not
  establish that an action log is complete or that any attempt happened. No
  retry decision is made or recommended; `action_log_completeness` and
  `retry_decision` are not graded.
- `PASS`, `VERIFIED` and `RESULT: PASS` are not safety claims.
  `VERIFIED != SAFE; PASS != SAFE`.
- No endorsement, adoption, partnership or independent audit of Clearance,
  its author, or any x402 #4774 participant is claimed.

## Files

- `fixtures/selliksss/` — pinned upstream `manifest.json`, `compare.py`,
  `LICENSE`, and the four transcript vectors.
- `fixtures/synthetic/cases.json` — twenty-two synthetic edge transcripts,
  including six dynamic-output/assignment controls, the empty-log pair, the
  seven-entry malformed-log control and three log-presence controls.
- `expected-results.json` — pinned full result for every case (26 cases).
- `verify.mjs` — manifest check, manifest/comparator/transcript-hash
  re-check, replay, five-property and boundary invariants, expected-result
  comparison.
- `MANIFEST.sha256` — SHA-256 for this packet, the implementation and the spec.
- `../../packages/x402/report-reference.mjs` — `CG-X402-RR/1` evaluator.
- `../../spec/x402-report-reference-v0.1.md` — profile specification.

Profile: `spec/x402-report-reference-v0.1.md` (`CG-X402-RR/1`)
Companion profiles: `spec/x402-receiver-bound-expectation-v0.1.md`,
`spec/x402-delivery-recovery-v0.1.md`
