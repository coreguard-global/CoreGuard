# x402 PR #4913 — two seams closed on the settlement-reference grader (2026-12-28)

Source: minia2auk's review of `packages/x402/settlement-reference-v03.mjs` at
[PR #4913 comment 8135501474](https://github.com/x402-foundation/x402/pull/4913#issuecomment-8135501474).
Both seams were real. Both are closed in code, with rows that would fail if the fix
regressed. The frozen 62-row v0.3 packet is untouched.

## Seam 1 — a bare CAIP-2 prefix reached the family branch

```js
} else if (response.network.startsWith("solana:")) {   // "solana:" passed
```

`network: "solana:"` with a valid 88-character signature graded **typed, actionable:
true**. So did `"eip155:"` with a canonical `0x…` hash. The family branch tested a
prefix, and a prefix is not a network.

Fix (tightened on 2026-12-31; grammar corrected 2027-01-01, see the update below):
a network must be a valid CAIP-2 identifier:

```
^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$
```

CAIP-2's reference class includes underscore (ChainAgnostic/CAIPs CAIP-2, commit
`cbee09d28850` "Support underscores in reference"). A bare prefix with an empty
reference, whitespace, a second colon, an overlong reference, or a non-CAIP-2
namespace holds **malformed** as `network_reference_invalid` with `hold: true` and
`actionable: false`, on every `SettleResponse` that carries a network (reference
present or omitted, any reference type). The check runs before the pending
MUST and before reference handling, so it is not tx_hash-only: a commitment whose value
matches its scheme pattern also holds malformed on an empty-reference network. A valid
CAIP-2 identifier in a recognized family whose network defines no canonical form for
`reference.type` keeps the rule-7 seam and still grades `unknown`, not malformed.

## Seam 2 — `settlement_pending` beside an empty transaction graded pending

`{ success: false, errorReason: "settlement_pending", transaction: "" }` returned
`outcome: "pending"`, `hold: false`. §9 says a `settlement_pending` SettleResponse MUST
carry a non-empty transaction, and the reviewer's point was exact: this is not a safety
hole, it is the grader being silent about a MUST.

Decision: the MUST is in scope now. Pending beside an empty transaction holds
**malformed** as `settlement_pending_without_transaction`, `hold: true`. A pending
envelope that does carry a transaction still grades `pending`, non-terminal, not
actionable and not held — the control row proves the other side, so the rule cannot
quietly swallow well-formed waits. `failed` and `settled` envelopes are untouched.

### Follow-up — whitespace-only transaction (comment 8151430825)

`response.transaction === ""` treated `" "` as carried. With a typed reference the
canonical-form rule still held it malformed, but with the reference omitted it fell
through to `reference_omitted` and graded `unknown` with `hold: false` — the §9 MUST
was not enforced for a blank string. The pending check now uses
`response.transaction.trim() === ""`, so a whitespace-only transaction is blank too:
`settlement-pending-whitespace-transaction-malformed` holds `malformed` /
`settlement_pending_without_transaction`, `hold: true`, `actionable: false`.

### Follow-up — blank transaction outside the pending rule (comment 8166530378)

minia2auk asked whether the two adjacent strict comparisons should use the same
blank rule. The answer separates classification from acceptance:

- An omitted reference beside a blank transaction (`" "`, `"\t"`, `"\n  "`) now
  reports `reference_omitted_on_empty_transaction`. The grade stays `unknown` and
  `hold` stays `false`: this is a reason-code classification, not a loosening of
  acceptance.
- `none` beside a whitespace-only transaction still holds `malformed` as
  `none_beside_nonempty_transaction`, and a `commitment` beside whitespace still
  holds `malformed` as `noncanonical_transaction`. Only the exact empty string
  satisfies the empty-transaction conditions; whitespace is never stripped into
  `""`.

Rows: `settled-whitespace-transaction-omitted-reference-unknown`,
`none-beside-whitespace-transaction-malformed`, and
`commitment-beside-whitespace-transaction-malformed`.

## Update 2026-12-31 — CAIP-2 grammar, network-check scope, and pending + blank + reference

Source: minia2auk's review at
[PR #4913 comment 8208829173](https://github.com/x402-foundation/x402/pull/4913#issuecomment-8208829173).
Three gaps were named and are closed in code and pinned rows:

1. **CAIP-2 grammar alignment.** The earlier `^(eip155|solana|hedera):[^\s:]+$`
   accepted a 33-character reference and graded it `typed`. The check is now the
   CAIP-2 identifier grammar `^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$`, applied to
   every network. `solana:main_net` is valid CAIP-2 and is graded rule 7 `unknown`
   (see the 2027-01-01 correction below). Rows:
   `solana-caip2-reference-underscore-unknown`,
   `solana-caip2-reference-overlong-malformed`, and
   `cosmos-empty-caip2-reference-malformed` (invalid identifier in another family).
   A 32-character reference is the valid boundary; the valid identifier
   `cosmos:cosmoshub-4` still grades rule 7 `unknown` (frozen v0.3 row).
2. **Scope: every `SettleResponse` that carries a network.** The gate is not scoped to
   a present reference and not type-scoped. `solana:` with the reference omitted still
   holds `malformed` / `network_reference_invalid`, not `unknown` / `reference_omitted`;
   `solana:` beside a declared `none` also holds `malformed` before the declaration is
   read. Rows: `solana-invalid-caip2-reference-omitted-reference-malformed`,
   `solana-invalid-caip2-reference-none-malformed`.
3. **Uncovered whitespace combination.** `settlement_pending` with `transaction: " "`
   and a valid typed reference now has an explicit row:
   `settlement-pending-whitespace-transaction-valid-reference-malformed` — outcome
   `pending`, non-terminal, grade `malformed` / `settlement_pending_without_transaction`,
   `hold: true`, `actionable: false`. The reference does not satisfy the §9 MUST.

### Spec-ready sentences for §5.3.3 (shared grading rules)

- **Network validity.** "A `SettleResponse` whose `network` is not a valid CAIP-2
  identifier (`namespace:reference`; namespace `[-a-z0-9]{3,8}`, reference
  `[-_a-zA-Z0-9]{1,32}` per CAIP-2 commit `cbee09d28850`, so underscore is valid) MUST
  be held as malformed before the reference is typed. This applies to every
  `SettleResponse` that carries a `network`, whether or not `reference` is present. A
  valid CAIP-2 identifier in a recognized family whose network defines no canonical
  form for `reference.type` is graded unknown under rule 7; `solana:main_net` is
  well-formed CAIP-2, but Solana cluster references are base58 and contain no `_`, so
  it has no canonical form for `tx_hash` and grades unknown, not malformed. If x402
  chooses to reject `_` for Solana, that restriction must be stated as x402's own
  profile rule or a Solana-namespace check, never attributed to CAIP-2."
- **Empty vs blank.** "Throughout this section, a `transaction` is *empty* only when it
  is the exact string `\"\"`, and is *blank* when it is empty or contains only
  whitespace. `settlement_pending` requires a non-blank transaction (§9), and an omitted
  reference beside a blank transaction uses the omitted-on-empty diagnostic; rule 4's
  empty-transaction condition for `none` and rule 5's allowance for `commitment` apply
  only to the exact empty string, never to a whitespace-only value."

## Update 2027-01-01 — underscore belongs to CAIP-2; `solana:main_net` is rule-7 unknown

Source: minia2auk's correction at
[PR #4913 comment 8242142221](https://github.com/x402-foundation/x402/pull/4913#issuecomment-8242142221)
and minikwave's confirmation at
[comment 8258187241](https://github.com/x402-foundation/x402/pull/4913#issuecomment-8258187241).
CAIP-2's reference class is `[-_a-zA-Z0-9]{1,32}` (ChainAgnostic/CAIPs CAIP-2,
commit `cbee09d28850` "Support underscores in reference"). The previous gate and
description attributed a narrower `[-a-zA-Z0-9]{1,32}` alphabet to CAIP-2; that was
wrong.

What changed:

- `CAIP2_RE` is now `^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$`. Underscore is accepted by
  the generic identifier gate on every network, for every reference type, whether or
  not `reference` is present.
- `solana:main_net` is re-graded from `malformed` to rule 7 `unknown`
  (`recognized_network_without_canonical_form`, `hold: false`, `actionable: false`).
  It is a well-formed CAIP-2 identifier, but Solana cluster/genesis references are
  base58 and contain no underscore; `main_net` is not a Solana cluster reference, so
  that network defines no canonical form for `tx_hash`. This is the same rule-7 bucket
  as `cosmos:cosmoshub-4`; the row id is now
  `solana-caip2-reference-underscore-unknown`.
- No row is added or removed: the hardening packet stays 18/18. The frozen 62-row v0.3
  packet is untouched (62/62, same bytes and report digest). `solana:mainnet` with an
  88-`5` signature still grades `typed`; a 32-character reference is still the valid
  boundary; a 33-character reference still holds `malformed`; bare `solana:` still
  holds `malformed` even with the reference omitted or `none`.
- If x402 later chooses to reject `_` for Solana, that needs its own explicit
  sentence (x402 profile restriction or Solana-namespace check) and the row grade
  follows that sentence. The generic CAIP-2 gate does not carry a narrower alphabet.

The spec-ready network-validity sentence above is updated to the CAIP-2 class and
states the `solana:main_net` rule-7 example. The empty-vs-blank sentence is unchanged
and still matches the grader.

### Mapping to §5.3.3 vocabulary (for shared conformance rows)

Outcome comes from `success` + `errorReason` first: `settled` / `failed` / `pending`
(non-terminal). The grader's `referenceGrade` and informative reason strings map to
§5.3.3's own terms without changing the packet:

| CoreGuard reason (informative) | §5.3.3 grade | hold |
|---|---|---|
| `ok` | accepted in canonical form (`typed`) | false |
| `declared_absence` | declared absence (`none`) | false |
| `network_reference_invalid`, `settlement_pending_without_transaction`, `none_beside_nonempty_transaction`, `noncanonical_transaction`, `legacy_typed_disagreement`, `network_missing`, `network_mismatch` | malformed | true |
| `reference_omitted`, `reference_omitted_on_empty_transaction`, `type_omitted`, `type_not_string`, `type_unlisted`, `qualifier_missing_*`, `commitment_scheme_unrecognized`, `recognized_binding_without_canonical_form`, `recognized_network_without_canonical_form`, `canonical_form_undefined_for_network` | unknown | false |
| `response_not_object`, `success_field_not_boolean`, `transaction_field_invalid`, `reference_not_object`, `value_missing`, `value_not_string`, `value_empty`, `qualifier_not_string`, `nonempty_type_beside_empty_transaction`, `none_beside_failure`, `none_value_present`, `none_qualifier_present`, `noncanonical_tx_hash`, `noncanonical_commitment`, `noncanonical_clearing_digest`, `noncanonical_psp_reference` | malformed | true |

## What did not move

The 62-row v0.3 packet, its bytes, its report bytes and its report digest are identical:
`70669` bytes / `7cf27adc…` packet, `19891` bytes / `e63bf250…` report. Neither fix
changes a row the packet contains, so nothing minia2auk ran becomes stale.

## Additive hardening packet

`spec/x402-settlement-reference-v0.3-hardening.json` — 18 settle rows, no observation
rows, 18/18 pass.

| Row | Grades |
|---|---|
| `solana-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `eip155-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `hedera-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `solana-caip2-reference-with-space-malformed` | malformed · network_reference_invalid · hold |
| `solana-caip2-second-colon-malformed` | malformed · network_reference_invalid · hold |
| `commitment-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `settlement-pending-empty-transaction-malformed` | malformed · settlement_pending_without_transaction · hold |
| `settlement-pending-whitespace-transaction-malformed` | malformed · settlement_pending_without_transaction · hold |
| `settled-whitespace-transaction-omitted-reference-unknown` | unknown · reference_omitted_on_empty_transaction · no hold |
| `none-beside-whitespace-transaction-malformed` | malformed · none_beside_nonempty_transaction · hold |
| `commitment-beside-whitespace-transaction-malformed` | malformed · noncanonical_transaction · hold |
| `settlement-pending-with-transaction-stays-pending` | pending · typed · non-terminal · not actionable · no hold |
| `settlement-pending-whitespace-transaction-valid-reference-malformed` | pending · malformed · settlement_pending_without_transaction · hold |
| `solana-caip2-reference-underscore-unknown` | unknown · recognized_network_without_canonical_form · no hold |
| `solana-caip2-reference-overlong-malformed` | malformed · network_reference_invalid · hold |
| `cosmos-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `solana-invalid-caip2-reference-omitted-reference-malformed` | malformed · network_reference_invalid · hold |
| `solana-invalid-caip2-reference-none-malformed` | malformed · network_reference_invalid · hold |

Pins: packet `24918` bytes / sha256 `e22cc7f2…`; report `6188` bytes / sha256
`cbb1f9ab…`.

```bash
node packages/x402/settlement-reference-v03.mjs --packet spec/x402-settlement-reference-v0.3-hardening.json
node scripts/build-x402-settlement-reference-v03-hardening-packet.mjs
node scripts/x402-settlement-reference-v03-sync.mjs
```

```text
node --test test/integrations/x402-settlement-reference-v03.test.mjs test/integrations/x402-settlement-reference-v03-hardening.test.mjs
```

## Boundary

Offline grader and rows only. No network, no chain client, no signer, no funds, no
finality claim. A graded reference is not a settled payment, and `hold` is not a safety
verdict. `VERIFIED != SAFE`; `PASS != SAFE`.
