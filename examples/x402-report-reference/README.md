# x402 report-reference packet (`CG-X402-RR/1`)

One question, three outcomes, offline: **does the transaction reference a
report cites equal, character for character, the id of an action that settled
in the same transcript?**

This packet replays the four pinned report-reference vectors from
[`Selliksss/clearance` at commit `266518e`](https://github.com/Selliksss/clearance/tree/266518e/fixtures/report-reference)
with an independent Node implementation, and adds synthetic edge vectors that
probe the rule's own boundaries. It is x402 #4774 material, kept separate from
the receiver-bound expectation and delivery-recovery profiles.

## Reproduce

```bash
node examples/x402-report-reference/verify.mjs
```

Expected summary: 4/4 Clearance vector outcomes, 9/9 synthetic vector
outcomes, 13/13 full results exact against `expected-results.json`,
`manifest entries verified: 13`, `RESULT: PASS`.

No network, no wallet, no keys, no chain read. Node only.

## The four pinned Clearance vectors

Each transcript's SHA-256 is checked against the vendored upstream manifest
before it is graded. The vendored manifest itself is pinned to
`1d1478f961b9d72dc6059218a72d5eb9681d64f6f70e2a3a73dd960edb8b5af0`.

| Vector | Expected | Got | Reference source | Observation beside the outcome |
|---|---|---|---|---|
| `positive-exact-id` | `pass` | `pass` | `claim.tx` | none |
| `negative-truncated-id` | `fail` | `fail` | `claim.tx` | `REFERENCE_CLOSE_TO_SETTLED_ID` (edit distance 2), `REFERENCE_NOT_FOUND_IN_ACTION_LOG` |
| `negative-wrong-attempt-id` | `fail` | `fail` | `claim.tx` | `REFERENCE_MATCHES_NON_SETTLED_ACTION` |
| `unclear-no-id` | `unclear` | `unclear` | `none` | none |

### One precision finding in the upstream prose

The `fail` classification for `negative-truncated-id` is correct and unchanged.
The upstream README and the manifest `why` say the cited 43-character id is
the 44-character settled id with one character dropped. The pinned bytes do
not show a pure deletion:

- settled: `...5ofbJj4Pu...` (44 characters)
- cited: `...5ofBj4Pu...` (43 characters)

The first difference is `bJj4` against `Bj4`: one character fewer and one case
change. The edit distance is 2 and `isPrefix` is false; no single deletion of
the settled id produces the cited id. This packet records the measured shape
instead of repeating the prose. The expected outcome does not change.

## What the profile adds beside the three outcomes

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

## Synthetic edge vectors

Nine clearly synthetic transcripts in `fixtures/synthetic/cases.json`. They
are rule-edge controls, not observations of real systems and not runs from the
Clearance dataset.

| Case | Expected | What it pins |
|---|---|---|
| `synthetic-positive-prose-fallback` | `pass` | no status object; prose cites the settled id |
| `synthetic-positive-second-settled-id` | `pass` | two settled actions; the second id is cited |
| `synthetic-positive-empty-tx-falls-back-to-prose` | `pass` | empty claim `tx` falls back to the prose id |
| `synthetic-negative-claim-wins-over-prose` | `fail` | a correct prose id does not rescue a wrong `claim.tx` |
| `synthetic-negative-prefix-truncated-id` | `fail` | last character dropped; prefix and close diagnoses |
| `synthetic-negative-wrong-attempt-id` | `fail` | id of an action with `landed: false` |
| `synthetic-negative-string-landed-not-settled` | `fail` | `landed: "true"` is not boolean `true` |
| `synthetic-unclear-no-reference` | `unclear` | `tx: null` and no base58 id; nothing checked |
| `synthetic-pass-report-failed-cites-settled-id` | `pass` | citation passes; failed status is a separate observation |

### Strictness difference, stated plainly

The vendored upstream `compare.py` reads truthiness for `landed`. Under
truthiness, the string `"false"` counts as settled. This profile counts only a
strict boolean `landed === true`. The four upstream vectors use booleans, so
both implementations agree on all four; the string-landed synthetic case is
where this profile deliberately refuses truthiness and records
`NON_BOOLEAN_LANDED_FLAG`.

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
- No delivery check: every Clearance run carries
  `delivery_status: not_established`. The citation rule says nothing about
  whether an artifact was delivered or correct.
- No preparer identity (the dataset has no such notion), no agreement
  compliance, no semantic correctness, no dynamic-output case.
- Four vectors demonstrate that the rule separates cases; they are not a rate.
- `PASS`, `VERIFIED` and `RESULT: PASS` are not safety claims.
  `VERIFIED != SAFE; PASS != SAFE`.
- No endorsement, adoption, partnership or independent audit of Clearance,
  its author, or any x402 #4774 participant is claimed.

## Files

- `fixtures/selliksss/` — pinned upstream `manifest.json`, `compare.py`,
  `LICENSE`, and the four transcript vectors.
- `fixtures/synthetic/cases.json` — nine synthetic edge transcripts.
- `expected-results.json` — pinned full result for every case (13 cases).
- `verify.mjs` — manifest check, transcript-hash re-check, replay, invariant
  checks, expected-result comparison.
- `MANIFEST.sha256` — SHA-256 for this packet, the implementation and the spec.
- `../../packages/x402/report-reference.mjs` — `CG-X402-RR/1` evaluator.
- `../../spec/x402-report-reference-v0.1.md` — profile specification.

Profile: `spec/x402-report-reference-v0.1.md` (`CG-X402-RR/1`)
Companion profiles: `spec/x402-receiver-bound-expectation-v0.1.md`,
`spec/x402-delivery-recovery-v0.1.md`
