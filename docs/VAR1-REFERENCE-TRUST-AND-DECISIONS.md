# VAR/1, the four hard questions

A reference field, a signature and a green check are the easy part of a receipt
profile. The four questions below are the ones that decide whether an integrator
can actually ship it, and each one is a module with tests in this repository
rather than a paragraph in a proposal.

## 1. Discovery: from `receipt_id` to bytes

`CG-REF/1` (`packages/agent-commerce/reference.mjs`).

A name is not evidence. Resolution therefore has one rule above all others: **a
name alone proves nothing**, and the module refuses to return `resolved` when the
identifier carries no checkable expectation.

Three identifier forms, in descending order of what the id itself proves:

| Form | What it proves before any network exists |
|---|---|
| `urn:sha256:<64 hex>` | content-addressed: whatever bytes arrive must hash to the id. The locator is irrelevant, so a mirror cannot lie. |
| `https://…` | a locator: it says *where*, never *what*. Bytes are checked against a registry entry or the caller's own expected digest. |
| opaque (`receipt-42`) | nothing. It can be looked up, but the outcome cannot be better than `unresolvable` unless the caller brings the expectation. |

Resolution order is fixed and each tier states what it can prove:

1. **inline** — the record travelled with the message.
2. **registry** — an index maps id to `{bytes, digest}`; a registry digest that
   disagrees with the id is `tampered` before the bytes are even judged.
3. **locator** — derived well-known paths (`/.well-known/var1/receipts/<sha256>`)
   or a locator id; fetched through an injected `fetchImpl`, with a hard byte cap
   and a timeout, and plain `http` refused unless the host is loopback and the
   caller explicitly opted in.

Four answers, never collapsed: `resolved`, `absent`, `unresolvable`, `tampered`.
`resolutionOutcome()` maps them onto CG-OUT/1 so the decision layer sees
`ABSENT` for silence and `UNRESOLVABLE_RECORD` for a present record that could
not be reached — two facts that are routinely merged and must not be.

## 2. Keys: trust, rotation, revocation

`CG-KEYS/1` (`packages/agent-commerce/trust.mjs`).

A signature proves a key signed. It does not prove the key is the right one.
Trust enters only by **pinning** (the verifier already believes this key) and
spreads only through **rotation statements signed by an already-trusted key**, so
a chain `A → B → C` verifies offline from a single pinned root, with no registry
and no key server. The public key embedded in an attestation is never used as
evidence of trust; it is exactly the input an attacker controls.

| Status | Meaning | Records signed then |
|---|---|---|
| `trusted` | in the closure, valid at `issuedAt` | accepted |
| `rotated` | genuine, but past its overlap window | refused after the overlap; earlier ones stay valid |
| `revoked` | a revocation applies at that time | refused, and retroactive revocation refuses history too |
| `expired` / `not-yet-valid` | outside the pinned validity window | refused |
| `unknown` | this keyring has no opinion | `NOT_CHECKED`, never `VERIFICATION_FAILED` |

Rotation carries an **overlap window**: the old key may still sign until a stated
instant, so a fleet rolls keys without a flag day, and a signature made after the
overlap is refused by name. Revocation carries **retroactivity**: a routine
retirement keeps yesterday's receipts valid, a compromise says they never were.
That distinction is the difference between a rotation and an incident, and a
vocabulary without it forces every consumer to guess which one happened.

## 3. Single use across sessions and systems

`CG-SPEND/1` (`packages/agent-commerce/spend.mjs`).

A receipt that says `used: false` is a receipt from before it was used. Single
use needs a log of spending, and the log has to survive three things: a restart,
a second worker, and a second party.

So the unit is a **signed spend attestation** — "this approval, under this nonce,
for this order, at this time, by this key" — appended to a log under an OS lock
(`wx` lock file, read-decide-append inside it, `fsync`, atomic rename). Four
concurrent processes racing for the same approval produce exactly one winner; the
losers see `spent`, and the log holds exactly one entry.

Across systems, the check is a fold over every log the verifier can see:

| State | Meaning |
|---|---|
| `unspent` | no supplied log mentions the approval |
| `spent` | the same approval and nonce is recorded |
| `conflict` | the same approval appears under a **different** nonce — two systems both believed they were first |
| `unreadable` | an entry fails its own signature; the log is not evidence any more |
| `busy` | the lock was not acquired; a refusal to guess, not a free pass |

`conflict` is the honest answer to the hard case. Two honest systems that
exchange logs end up with the same conflict list, which is what makes it
actionable: it names the double spend instead of picking a winner after the fact.

**Stated limit, not hidden:** the ledger is only as global as the logs supplied.
There is no world-wide register here. A deployment that needs stronger freshness
publishes the log head — the anchor module already produces a Merkle root — and
refuses approvals whose head is older than its policy. That is a deployment
decision with a number attached, not a claim this library makes for you.

## 4. Verification result → payment decision

`CG-DECIDE/1` (`packages/agent-commerce/decision.mjs`).

The mapping between "what we know" and "do we ship" is a policy, and most
integrations fail in one of two directions: a **false decline** (missing evidence
treated as a failure, which makes adoption lose money) or a **false trust**
(missing evidence rendered as green, which makes the record useless afterwards).
Four decisions, not two:

| Outcome | strict | balanced | availability |
|---|---|---|---|
| `VERIFIED` | ALLOW | ALLOW | ALLOW |
| `VERIFICATION_FAILED` | DECLINE | DECLINE | DECLINE |
| `UNRESOLVABLE_RECORD` | HOLD | HOLD | ALLOW_UNVERIFIED |
| `ABSENT` | ALLOW_UNVERIFIED | ALLOW_UNVERIFIED | ALLOW_UNVERIFIED |
| `NOT_CHECKED` | ALLOW_UNVERIFIED | ALLOW_UNVERIFIED | ALLOW_UNVERIFIED |

The invariants are enforced over all fifteen cells, not asserted in prose:

- only `VERIFICATION_FAILED` can ever `DECLINE`;
- `ALLOW_UNVERIFIED` always carries `unverified: true`, so a risk engine, an
  auditor or a disputes team can see that nothing was checked;
- a bare `ALLOW` can only come from `VERIFIED`;
- an unknown outcome throws instead of defaulting to an allow.

Every decision carries a one-sentence explanation, so a support ticket does not
need a codebook to say why a payment was held.

## What each party gets

This is the part a standards reviewer is entitled to ask for, so it is stated as
consequences rather than as intentions:

| Party | What changes for them |
|---|---|
| **Merchant** | Disputes become evidence: the executed order is compared field-by-field with the approved intent, and the comparison is replayable offline. No integration with CoreGuard is required to *receive* a receipt, and nothing about their checkout changes. |
| **Agent platform** | A liability boundary that is written down: an approval, its exact intent, the execution, and whether the platform checked it. The four-decision table is what stops "we verified" from meaning nothing. |
| **Payment service provider / risk** | A deterministic, named-class input instead of a score. `unverified` is visible rather than inferred, and `conflict` on consumption is a signal they cannot currently get from anyone. |
| **Auditor / regulator** | Offline verification with no account, no key and no call to either implementation. Key rotation and revocation history is itself signed data, so "was this key valid then" is answerable. |
| **Independent implementers** | Two implementations already disagree productively: AER-1 publishes a corpus (72 files, 143 vectors, one set digest) and CoreGuard runs it. The interop page judges all 143 against the pinned expectations, including the anchor layer's offline resolution fact; the corpus runner replays 55 end to end (id-binding, merkle, unicode, anchor, anchored records and schema 0.4) and names the other 84 as not checked. Conformance is a command, not a claim. |
| **Consumers** | Fewer false declines: a merchant that never adopted receipts is not scored as failing, and a payment that had no receipt is not a payment that failed verification. |

None of this requires ACP to adopt anybody's schema. The interoperability surface
stays two optional string fields; everything above is the profile's business, on
the profile's own clock.

## Run it

The four mechanisms above are not a reading exercise. `docs/VAR1-PILOT-KIT.md`
and `examples/var1-pilot-kit/` carry one command that runs a local reference
merchant, signs a receipt, fetches it by content-addressed id, verifies it
offline against one pin, spends the approval once across processes, and prints
the rows where the verifier refuses. Exit 0 only if every row lands where the
report says it should.

## Verifier stack pinning — annex input

A signature check is a fact about one verifier path, not a property of the bytes
alone: independent implementations can disagree on the same signature (edge-case
encoding, small-subgroup handling, curve validation). A receipt profile that
wants third-party disputes to be replayable should therefore be able to say
*which path* produced the verdict. The shape below is the input we would give an
annex; it is additive and opt-in, and a receipt that omits it stays verifiable.

- `verification.stack` SHOULD name the algorithm, the canonicalization rule and
  the verifier implementation **with its version and its edge-semantics
  configuration** (`{name, version, config?, runtime?}`). A name without a
  version does not identify a path, and a version without its configuration does
  not either: the same `@noble/curves 2.4.0` accepts a small-order vector set by
  default and rejects all of it under `zip215:false`. `runtime` pins the crypto
  backend for the same reason.
- `verification.corpus` MAY carry the identifier, the head and the SHA-256 of the
  data files the verifier was checked against (manifest, vectors, rows), so a
  third party can replay the same path instead of trusting a prose claim.
- A profile MUST state the vocabulary for a check: `PASS`, `FAIL`, `ABSENT`
  (no record exists to check), `NOT_CHECKED` (a path is pinned or a corpus is
  available but not run), and `DIVERGENT` (two pinned paths disagree on the same
  bytes). The first four map onto AER-1's outcomes one for one — `PASS` to
  `verified`, `FAIL` to `verification failed`, `ABSENT` to `absent`, and
  `NOT_CHECKED` to `not checked`. AER-1's `rejected: unresolvable record` — a
  record that exists but cannot be resolved into a checkable object — is left
  **unmapped on purpose**, because the annex vocabulary holds no term for it and
  folding it into `ABSENT` would merge two facts that the decision layer is
  built to keep apart. `DIVERGENT` is a finding about the ecosystem, not a named
  failure of either party.
- Pinning MUST NOT be read as semantic validity: a signed, verified receipt says
  the approval→execution binding is intact under that path, not that the order
  was lawful, correctly priced or honestly executed. `VERIFIED ≠ SAFE`.

### What a corpus head move does to a pin

A corpus moves for reasons that have nothing to do with its vectors: a README
paragraph, a CI file, a tag. If every head move invalidated a pin, the pin would
be a fact about a hosting provider rather than about bytes. So the pin is
addressed by its data, not by its head: `pinDigest` covers the manifest, vector
and row digests and deliberately excludes `head`. Two observations of the same
bytes at different heads therefore produce the same pin digest, and the refresh
is an annotation rather than a new pin.

The rule is `CG-CORPUS-PIN/1` (`packages/agent-commerce/corpus-pin.mjs`), and it
has four answers, not two:

| Relation | What moved | Action | Replay |
|---|---|---|---|
| `unchanged` | nothing | none | no |
| `head-moved-data-identical` | head only; every pinned data digest identical | the pin stands; the new head is appended as a refresh | no |
| `data-changed` | at least one pinned data digest, named | a new pin version and fresh replay evidence; the previous pin is retained | yes |
| `incomparable` | a digest is missing or malformed | a pin must be established; this is never a pass | no |

The same rule is a command (`scripts/corpus-pin.mjs`, with `--pinned` and
`--observed` taking either corpus record) whose exit code is the verdict: 0 for
a standing pin, 1 when the data moved, 2 when the two records cannot be compared.
A missing digest exits 2 rather than passing, because "I could not read the pin"
and "the pin did not move" are different facts.

Stated limit: this reads bytes, not history. It can say the data is identical;
it cannot say the observed head descends from the pinned one, and it fetches
neither. A rewind and a fast-forward compare alike here, which is the honest
reading of an offline check — the ancestry question belongs to whoever holds the
history, not to the verifier.

That is the whole annex surface we would argue for. A corpus contribution is
useful only if it keeps the same discipline: fixed bytes, manifest-locked,
replayable with one command, negatives included, and a version pin, so a
divergence is reproducible rather than anecdotal. A refresh rule is useful in
the same way only if it can be run: the table above is a module with tests, not
a paragraph a reviewer has to interpret.

## Boundary

No network in the modules except through injected functions. No private key in
this repository. No broadcast. `VERIFIED` is a claim about evidence, never about
safety, and the spend ledger is explicit about what it cannot see.
