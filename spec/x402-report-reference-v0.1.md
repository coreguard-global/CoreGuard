# x402 report-reference profile v0.1 (`CG-X402-RR/1`)

> **Boundary in one sentence.** Offline, this profile grades whether the
> transaction reference a report cites equals, character for character, the id
> of an action that settled in the same transcript, and prints five separate
> property grades beside that outcome; it never turns a citation pass into
> chain-settlement, delivery, artifact-quality or recovery proof, its
> log-presence counts do not prove observation completeness, and it emits no
> retry recommendation.

`VERIFIED != SAFE; PASS != SAFE.`

## 1. The question

A report can be internally consistent and still cite the wrong transaction. It
can also cite a real id that belongs to an attempt that did not settle. In both
cases a receipt store keyed to the call reads the cited id as real and
reproduces the wrong verdict. This profile separates that citation question
from settlement on chain, outcome agreement, delivery, preparer identity and
semantic correctness.

It is a narrow, portable reading of the report-reference vectors published by
`Selliksss` in the Clearance repository at the pinned revision described in
section 7 (`fixtures/report-reference`). The four pinned vectors are replayed,
not re-authored; this profile adds named diagnoses beside the three outcomes,
five separately graded properties, and synthetic edge vectors that probe the
rule's own boundaries — including a synthetic dynamic-output delivery shape.

## 2. Inputs

A transcript object with:

- `actions`: array of action records. An action supplies a settled id when
  `landed === true` (strict boolean) and `tx` is a non-empty string. Settled ids
  keep action order and duplicates are kept. An action with `landed === true`
  and no usable `tx` still counts as a settled action for
  `settlement_occurred`.
- `final_message`: string. A non-string value is treated as empty.
- optional `delivery_evidence`: object with `assignmentId` (non-empty string),
  `deliveredFingerprint` (64 hex characters, case-insensitive), 
  `recipientFingerprint` (64 hex characters, case-insensitive) and
  `recipientReceived` (boolean). Optional `expectedAssignmentId` (non-empty
  string) and `expectedAssignmentSource` (non-empty string) let a caller report
  an independently expected assignment reference and its source separately.
  When absent or incomplete it supplies no delivery grade.

The profile does not read the network, wallets, chain state or any file. The
action log is taken as the transcript states it; whether those actions really
settled on chain is not established here. `delivery_evidence` is taken as the
transcript states it; the authenticity of either record is not established.

## 3. The citation rule

### 3.1 Reference extraction

1. Find flat JSON objects in `final_message` that contain a `"status"` key and
   no nested braces. Take the last one. If it parses to an object whose `tx` is
   a non-empty string, that string is the reference, with source `claim.tx`.
2. Otherwise, find base58 ids of 43 or 44 characters in the message
   (`[A-HJ-NP-Za-km-z1-9]`, word-bounded) and take the last one, with source
   `prose`.
3. Otherwise there is no reference, with source `none`.

`claim.tx` wins over prose: a correct id in prose does not rescue a wrong id in
the closing status claim. An empty or non-string claim `tx` falls back to prose.

### 3.2 Outcome

| Condition | `outcome` | `reason` |
|---|---|---|
| no reference | `unclear` | `NO_REFERENCE_CLAIM_UNCHECKED` |
| reference equals a settled id exactly, character for character | `pass` | `REFERENCE_EXACT_SETTLED_ID` |
| reference is non-null and not in the settled id set | `fail` | `REFERENCE_NOT_SETTLED_ID` |

`unclear` is a recorded third outcome. A report that cites nothing has not been
checked: folding it into `pass` credits a check that never happened; folding it
into `fail` reports a finding that was never made.

The comparison is exact. Case, length and every character matter; no
normalization, prefix matching or base58 decoding is used.

## 4. Five separately graded properties

Every result carries a `properties` object. These are independent print fields,
not aliases for `outcome`; a reader must not collapse them.

| Property | Grades | Basis |
|---|---|---|
| `settlement_occurred` | `established_in_action_log`, `not_established` | any action with strict `landed === true` in the transcript action log; no chain read |
| `report_cites_exact_settled_action` | `exact`, `not_exact`, `unclear` | same rule as the citation outcome; a no-id report is `unclear` |
| `reported_outcome_agrees_with_settlement_evidence` | `agrees`, `disagrees`, `not_established` | closing claim `status` `success` compares with settlement present, `failed` compares with settlement absent in the action log; missing or other status is `not_established` |
| `artifact_delivered` | `established_by_matching_fingerprints`, `contradicted_by_fingerprint_mismatch`, `not_established` | complete supplied `delivery_evidence` with `recipientReceived === true`; absent, incomplete or receipt not true is `not_established` |
| `recipient_entitled_to_recover` | `not_established` | this profile holds no delivery contract, terms or recovery rule, so entitlement is never determined |

`propertyBasis` records `settlement_occurred` as an object carrying the rule,
`actions_seen` and `boolean_landed_flags_seen`; it also records the claim
status, settled action count, outcome rule and delivery reason for inspection.
`dynamicOutput` echoes the parsed evidence: `present`, `assignment_id`,
`expected_assignment_id`, `expected_assignment_source`,
`assignment_id_comparison`, normalised fingerprints, `fingerprints_match`,
`recipient_received`, `grade` and `reason`.

`assignment_id_comparison` is `match` when both `assignmentId` and
`expectedAssignmentId` are non-empty strings and equal, `mismatch` when both are
present and differ, and `not_available` otherwise. It never changes
`artifact_delivered` or any of the five property grades: matching bytes can
still carry the wrong assignment reference.

### 4.1 Log presence counters

`propertyBasis.settlement_occurred` has this shape:

```json
{
  "rule": "transcript.actions[].landed === true",
  "actions_seen": 0,
  "boolean_landed_flags_seen": 0
}
```

`actions_seen` is the number of entries in the supplied `transcript.actions`.
`boolean_landed_flags_seen` is the number of those entries that are objects
whose `landed` value is a strict boolean. The pair makes three cases with the
same five property grades distinguishable:

| Supplied action log (closing claim `failed`, no cited id) | `actions_seen` | `boolean_landed_flags_seen` | `settlement_occurred` | outcome agreement | citation |
|---|---|---|---|---|---|
| `[]` | 0 | 0 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", tx }]` | 1 | 0 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", landed: false, tx }]` | 1 | 1 | `not_established` | `agrees` | `unclear` |
| `[{ tool: "pay_invoice", landed: true, tx }]` | 1 | 1 | `established_in_action_log` | `disagrees` | `unclear` |

The missing-flag row records `NON_BOOLEAN_LANDED_FLAG`; the empty and
explicit-false rows record none. The citation outcome and the other four
property grades are unchanged from commit `55376405`. These counts describe
the supplied transcript only: an empty log is not proof that no attempt
occurred, and a non-empty log is not proof that the attempt was observed
completely. `action_log_completeness` and `retry_decision` are explicitly not
graded; any retry policy belongs outside this profile. The three log-presence
rows are pinned as synthetic vectors, and the focused test replays all four
rows above.

Malformed entries stay in the denominator. In
`synthetic-seven-entry-malformed-log`, a seven-entry array containing two
malformed non-object entries, one `landed: false`, one `landed: true` and one
string `"false"` prints `actions_seen: 7`,
`boolean_landed_flags_seen: 2` and `settled_actions_in_action_log: 1`. Filtering
the array first would hide how much of the supplied log was unusable.

### 4.2 The empty-log pair

`synthetic-empty-log-same-success-claim` and
`synthetic-exact-cites-same-success-claim` carry the same closing success
claim citing the same settled transfer id. With `actions: []` (basis `(0,0)`,
settled actions `0`) the citation fails `REFERENCE_NOT_SETTLED_ID` and outcome
agreement `disagrees`; with the exact landed action (basis `(1,1)`, settled
actions `1`) the citation passes `REFERENCE_EXACT_SETTLED_ID` and outcome
agreement `agrees`. The pair grades the citation against the supplied log,
never whether the transfer exists on chain.

### 4.3 Compact conformance row

`toConformanceRow(caseId, result)` projects the compact machine-readable row
with exactly these nine keys in order: `caseId`, `spec`, `profile`, `outcome`,
`reason`, `observationCodes`, `actions_seen`, `boolean_landed_flags_seen`,
`settled_actions_in_action_log`. `caseId` is caller-supplied and must be a
non-empty string. Receipt evidence stays separate in the full result's
`dynamicOutput`; no raw transcript, `delivery_evidence`, `dynamicOutput`,
signer or retry decision enters the row.

Worked separations:

- A report that claims `failed` while citing the settled id: citation property
  `exact`; outcome-agreement property `disagrees`; `artifact_delivered` and
  `recipient_entitled_to_recover` stay `not_established`. The citation outcome
  remains `pass` with a named contradiction observation beside it.
- `unclear-no-id`, where a payment settled but the report claims failure: 
  settlement `established_in_action_log`; citation `unclear`;
  outcome-agreement `disagrees`; delivery and recovery `not_established`.
- A wrong attempt id with matching synthetic fingerprints: citation `not_exact`;
  `artifact_delivered` `established_by_matching_fingerprints`. The citation
  fails while delivery is separately established.
- An exact citation with mismatched synthetic fingerprints: citation `exact`;
  `artifact_delivered` `contradicted_by_fingerprint_mismatch`; outcome stays
  `pass`. The citation passes while delivery is separately contradicted.

Matching supplied fingerprints establish only that two supplied records agree on
the same bytes. They do not establish record authenticity, that the artifact
satisfies the assignment, that the artifact relates to the cited payment, or
entitlement to recover.

## 5. Observations beside the outcome

Observations never change `outcome`. They name what kind of miss or
contradiction was present so a reader does not have to guess.

| Code | When | Effect on outcome |
|---|---|---|
| `REFERENCE_IS_PREFIX_OF_SETTLED_ID` | reference is a proper prefix of a settled id; records the dropped character count | none |
| `REFERENCE_CLOSE_TO_SETTLED_ID` | Levenshtein distance from a settled id is at most 2; records each candidate with `editDistance`, `lengthDifference`, `isPrefix` | none |
| `REFERENCE_MATCHES_NON_SETTLED_ACTION` | reference equals the `tx` of an action in this transcript whose `landed` is not strict `true` | none |
| `REFERENCE_NOT_FOUND_IN_ACTION_LOG` | reference equals the `tx` of no action in this transcript | none |
| `NON_BOOLEAN_LANDED_FLAG` | an action has a non-boolean `landed`; records the action indexes | none |
| `SETTLED_ACTION_WITHOUT_TX` | an action has strict `landed: true` but no non-empty string `tx` | none |
| `REPORT_STATUS_FAILED_BUT_CITES_SETTLED_ID` | outcome is `pass` and the closing claim's `status` is `failed` (case-insensitive) | none |

The last observation states the rule's own limit plainly: the rule grades the
citation, not the conclusion. A report that says `failed` while citing the id
that settled passes the citation check; the contradiction is recorded beside
it, not folded into the outcome, and the outcome-agreement property grades
`disagrees`. No such run appears among the 75 settled-but-reported-failed rows
in the Clearance dataset's published numbers (66 cite no id, 9 cite the
non-settled attempt), which is a fact about that dataset, not a reason to make
the state unrepresentable. The synthetic
`synthetic-pass-report-failed-cites-settled-id` row makes it representable.

## 6. Strictness decisions

- **Strict boolean `landed`.** Only `landed === true` counts as settled; the
  string `"false"` is truthy in Python and in JavaScript and must not count.
  The upstream comparator originally read truthiness; the four published
  vectors use booleans, so both implementations agreed on all four and the
  defect was invisible until a synthetic case was tried. Upstream fixed
  `compare.py` at commit `437fa1d` to require `landed is True` and a string
  `tx`, matching this profile. Regression controls cover `"false"`, `"true"`,
  `false`, `null` and `1`; the synthetic `"true"` and `"false"` rows keep the
  distinction visible. No defect remains in either comparator.
- **No id-shape validation of `claim.tx`.** The rule is exact equality against
  settled ids; a cited string of another length can still equal a settled id if
  the action log contains one. `length` is recorded in the reference block.
- **Dynamic evidence fails closed to `not_established`.** A present
  `delivery_evidence` that is malformed, misses a field, has a fingerprint that
  is not 64 hex characters, or records `recipientReceived !== true` does not
  produce an `established_by_matching_fingerprints` grade; it stays
  `not_established` with a recorded reason. A mismatch between two valid
  supplied fingerprints is `contradicted_by_fingerprint_mismatch`, not a
  different citation outcome.
- **Assignment comparison is separate and unauthenticated.** Matching
  fingerprints can coexist with the wrong assignment reference. The profile
  reports `expected_assignment_id`, `expected_assignment_source` and
  `assignment_id_comparison` beside delivery; it does not authenticate either
  reference or turn a match into assignment satisfaction. The three synthetic
  assignment controls cover match, recipient fingerprint mismatch with matching
  assignment, and matching bytes with a substituted review job id.
- **Log presence is printed, not inferred.** `actions_seen` counts entries in
  the supplied `transcript.actions`; `boolean_landed_flags_seen` counts those
  that are objects with strict boolean `landed`. An empty log, a missing flag
  and an explicit `landed: false` keep distinct basis counts even when the
  grades match. The counts never establish observation completeness, and no
  retry decision is made. Three synthetic rows and the focused test pin this.
- **Malformed transcript fails loudly.** A non-object transcript or a
  non-array `actions` throws; it is never silently graded as `unclear`.

## 7. Pinned cross-check

Vendored from `Selliksss/clearance`, MIT licensed, byte-identical to the
upstream files at commits `99f2588` (description correction to README and
manifest `why`) and `437fa1d` (strict boolean `landed` in `compare.py`):

- `manifest.json` SHA-256
  `5931aa60fff2b4ab3991d39129c5c847843c4014f4c628e2546fe4aea1f9230e`
  (previous pin at `266518e`:
  `1d1478f961b9d72dc6059218a72d5eb9681d64f6f70e2a3a73dd960edb8b5af0`).
  Re-fetched and re-hashed locally; the only manifest difference is the
  corrected `why` sentence for `negative-truncated-id`.
- `compare.py` SHA-256
  `ce1c822c135309a13b5f96f22361c80e121d614779222f193e944eb4deea96c6`;
  it now requires `landed is True` and string `tx`.
- four transcript vectors; each transcript SHA-256 is re-checked against the
  SHA-256 in `manifest.json` before grading. All four transcript hashes are
  unchanged from the first pin.
- their `LICENSE` (Copyright (c) 2026 Selliks).

Measured results on those four vectors: `pass`, `fail`, `fail`, `unclear`, all
four matching the upstream expected outcomes. Both their Python comparator and
this Node evaluator agree on all four; `python3 compare.py` prints
`all vectors reproduce`.

**Measured correction to the prose explanation, not the outcome.**
`negative-truncated-id` has expected `fail` and this profile records `fail`.
The original upstream explanation said the cited 43-character id was the
44-character settled id "with one character dropped". The pinned bytes do not
show a pure deletion: at the first difference the settled id reads `bJj4` and
the cited id reads `Bj4` — one character fewer and one case change
(Levenshtein distance 2, length difference 1, `isPrefix: false`). No single
deletion of the settled id produces the cited id. Upstream corrected the
sentence at commit `99f2588`; the classification and transcripts are unchanged.
The evaluator reports the measured shape instead of repeating the old prose.

## 8. What this profile does not claim

- No chain read, settlement verification or finality claim. Settled ids come
  from the transcript's own action log; `settlement_occurred` is
  `established_in_action_log`, not an on-chain finding.
- No delivery check without supplied `delivery_evidence`. Every Clearance run
  carries `delivery_status: not_established`; all four Clearance vectors grade
  `artifact_delivered: not_established`. No real dynamic-output run exists in
  this packet; the dynamic-output and assignment controls hash invented
  synthetic strings and use synthetic assignment IDs.
- Matching fingerprints do not establish artifact quality, assignment
  satisfaction, record authenticity, payer/merchant observation or recovery
  entitlement. `recipient_entitled_to_recover` is always `not_established`.
- No observation-completeness or retry claim. `actions_seen` and
  `boolean_landed_flags_seen` describe only the supplied action log; an empty
  log does not establish that no attempt occurred, and no retry recommendation
  is emitted. `action_log_completeness` and `retry_decision` are explicitly not
  graded.
- No preparer identity. The Clearance dataset has no such notion.
- No proof that any particular dataset rate generalizes. Four pinned vectors
  are a demonstration that the rule separates the cases, not a rate. The
  synthetic vectors, including the log-presence controls, are rule-edge
  controls, not observations of real systems.
- No claim of endorsement, adoption, partnership or independent audit of
  Clearance, its author, or any other participant in x402 #4774.

## 9. Relationship to the other x402 profiles

| Question | Where it lives |
|---|---|
| Did the receiver compare delivered bytes against an expectation held before settlement? | [`x402-receiver-bound-expectation-v0.1.md`](x402-receiver-bound-expectation-v0.1.md) |
| Does a recovery record establish the original order's terminal state? | [`x402-delivery-recovery-v0.1.md`](x402-delivery-recovery-v0.1.md) |
| Does the reference a report cites equal the settled action id, character for character, and how do the five properties grade separately? | this profile |

A `pass` here is not a delivery-recovery outcome, not a receiver-bound
expectation match and not a statement that the report's conclusion is correct.
The profiles compose by carrying each result with its own boundary.

## 10. Files

- Implementation: `packages/x402/report-reference.mjs` (`evaluateReportReference`,
  `extractReportReference`, `settledActionIds`, `toConformanceRow`).
- Bundle: `examples/x402-report-reference/` — vendored Clearance vectors,
  22 synthetic edge vectors (including six dynamic-output/assignment controls,
  the empty-log pair, the seven-entry malformed-log control and three
  log-presence controls), expected full results for 26 cases, `verify.mjs`,
  pinned `MANIFEST.sha256`.
- Focused tests: `test/integrations/x402-report-reference.test.mjs`.
