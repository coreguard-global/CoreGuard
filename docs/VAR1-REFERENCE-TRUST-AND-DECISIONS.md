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

### What a corpus head or release move does to a pin

A corpus moves for reasons that have nothing to do with its vectors: a README
paragraph, a CI file, a tag. If every head move invalidated a pin, the pin would
be a fact about a hosting provider rather than about bytes. So the pin is
addressed by its data and its release, not by its head: `pinDigest` covers the
manifest, vector and row digests plus the release identity — a signed tag or a
release DOI — and deliberately excludes `head`. Two observations of the same
bytes at different heads therefore produce the same pin digest, and the refresh
is an annotation rather than a new pin.

The release is the opposite dimension, and it is why the digest has a second
input. Two byte-identical observations on either side of a release boundary are
two different pins: the pin names a version, not only a byte string, and a
verifier that silently kept the old identity across a release bump would be
asserting which release it ran when it never looked. A release is written as
`tag:<id>:signed`, `tag:<id>:unsigned` or `doi:<id>`; the object form
`{kind, id, signed?}` is accepted too. Tag ids keep their case (a tag name is a
literal), DOI ids are case-folded (a DOI is case-insensitive), and a DOI is
never `signed` — it is already an immutable, citable identifier. A declared
release that cannot be read is `incomparable`, never "no release": folding a
typo into absence would compare an unreleased pin with a released one and call
them identical.

The canonical string grows a `release=` line only when a release is declared.
That is deliberate: a pin minted before this dimension must keep the identity it
was published with, and rewriting every existing `pinDigest` to announce a
dimension it never had would be a worse break than the one it prevents. Dropping
a declared release still changes the relation (`release-changed`), even though
the digest returns to its pre-release value — the digest is one place the change
shows, not the only one.

The rule is `CG-CORPUS-PIN/1` (`packages/agent-commerce/corpus-pin.mjs`), and it
has five answers, not two:

| Relation | What moved | Action | Replay |
|---|---|---|---|
| `unchanged` | nothing | none | no |
| `head-moved-data-identical` | head only; every pinned data digest identical | the pin stands; the new head is appended as a refresh | no |
| `release-changed` | the release identity only; every pinned byte identical | a new pin version against the new release; the previous pin is retained | no |
| `data-changed` | at least one pinned data digest, named | a new pin version and fresh replay evidence; the previous pin is retained | yes |
| `incomparable` | a digest or release is missing or malformed | a pin must be established; this is never a pass | no |

`data-changed` outranks `release-changed` when both move: identical bytes are
the weaker claim, and a pin that needs a replay should ask for one.

The same rule is a command (`scripts/corpus-pin.mjs`, with `--pinned` and
`--observed` taking either corpus record, and `--release` stamping the observed
record with a release the file does not carry) whose exit code is the verdict: 0
for a standing pin, 1 when the data or the release moved, 2 when the two records
cannot be compared. A missing digest or an unreadable release exits 2 rather
than passing, because "I could not read the pin" and "the pin did not move" are
different facts.

The release dimension has a command of its own, so it is checkable without a
corpus record: `node scripts/corpus-release.mjs --release tag:v1.2.3:signed`
prints the canonical identity and exits 2 when the declaration cannot be read,
and `--pinned … --observed …` answers whether the release moved (0 same, 1 new
identity, 2 unreadable). The rules are `parseCorpusRelease` and
`compareCorpusRelease` in the same module; the commands are thin, and everything
that decides is a tested function.

### Anchoring the kit a corpus replays

A corpus that replays someone else's kit has a provenance question the head
cannot answer: which version of the kit were these rows produced against? That
belongs to the kit, not to the corpus, so it is stated beside the pin instead of
inside its digest.

For the kit in the SEP #329 thread the anchor is Zenodo record 24513883 — kit
v1.6.1, version DOI `10.5281/zenodo.24513883`, concept DOI
`10.5281/zenodo.23677114`. Read live from the record: it publishes exactly one
digest, the AER-1 **evaluated-set** digest
`sha256:4ea44dc07125a6f9b7fa472450a30fb56265771cfe87b1772a02b03d1fc166f2`, in
its description and as `evaluated_set_digest` in its `corpus.json`. It carries
none of the divergence corpus's files — its files are `conformance.py`,
`conformance.js` and the kit's own `corpus.json` — so no pin digest can be
recomputed from it. The DOI anchors the kit the corpus replays, not the corpus
itself, and the annex says so rather than implying more.

The anchor is compared as values, like everything else here: the pin states the
DOI, the record it expects, and that record's published digest; the caller
resolves the DOI; the module never fetches. Three relations, reported beside the
pin rather than folded into it:

| Relation | Meaning | Forces a replay |
|---|---|---|
| `anchor-matches` | the resolved record is the stated record and version, and the digest it carries is the stated one | no |
| `anchor-stale` | the DOI resolves to a different record or version, or the digest it carries differs | no — no byte moved |
| `anchor-unresolvable` | no anchor on the pin, an unreadable anchor, or a resolution that returned nothing | no |

A stale anchor never becomes `data-changed` and never demands a replay: the
bytes did not move, so the honest report is that the provenance statement is out
of date, not that the evidence changed. The five tests that hold this are
`test/integrations/second-dimension.test.mjs`, written by Zambo against the
comparator before the dimension existed.

The anchor question also runs from a shell, without a corpus record:
`node scripts/corpus-pin.mjs --anchor <anchor.json|inline-json> --resolved
<record.json|inline-json>` prints the relation and exits 0 on `anchor-matches`,
1 on `anchor-stale`, 2 on `anchor-unresolvable`. The stale code is 1 and not 2
on purpose: the values were read, they disagree with the pin, and that is a
freshness signal someone can act on — not an unreadable input.

Comparison and publication ask different questions, so the anchor has one
switch scoped to the second: `--release-anchor` (or `{ anchorGate: true }`). In
an ordinary compare it is off, and a stale anchor is reported beside a pin that
still stands at exit 0 — no byte moved, so nothing was repinned. At release the
pin is about to be published, and a stale anchor would ship a citation naming a
version it no longer means even with every digest identical; an unresolvable
anchor would ship a claim nobody observed. There the gate fails the pin:
the stale state exits 1 with `refresh-anchor`, and the unresolvable one
exits 2 with `pin-required`. Neither stale nor unresolvable demands a replay,
because the fix is the citation, not the bytes.

The states keep one name in both contexts — `anchor-stale`,
`anchor-unresolvable`, `anchor-check-failed` — because the state is the same
fact whether it is reported at compare time or enforced by the gate; what
changes at release is the consequence, carried by the exit code and the
action, not by a second name. A failed resolution call is a third, distinct
fact: at release it blocks as `anchor-check-failed` (exit 2, `retry-check`),
so the record says the check never completed instead of blaming the citation
for the resolver's outage. If there is no readable pinned anchor to resolve,
the failed check falls through to `anchor-unresolvable`: there was nothing to
attempt, and the fix is the pin. The gate only applies to a pin that otherwise
stands: a moved digest stays `data-changed` and is never relabelled as an
anchor problem.

Stated limit: this reads bytes and declarations, not history. It can say the
data is identical; it cannot say the observed head descends from the pinned one,
and it fetches neither. A rewind and a fast-forward compare alike here, which is
the honest reading of an offline check — the ancestry question belongs to
whoever holds the history, not to the verifier. For the same reason it compares
the release a pin claims but does not verify that a tag is signed, or that a DOI
resolves to these bytes: that needs keys and a network this module never has.

### Citing a corpus

A pin says which bytes a verifier ran. A *citation* is the other half: a claim
about those bytes made in a document, and it is checkable only if it names four
things — `corpus`, `algorithm`, `digest`, `scope`. Two corpora in the SEP #329
thread are hashed under two different rules: whole-file SHA-256 (`sha256-file`),
and the manifest style — SHA-256 over `path + NUL + per-file sha256 + LF` sorted
by path (`manifest-path-nul-sha256`). The same corpus under the two rules
produces two different strings, so a citation that omits the algorithm is a
string and not evidence, and comparing across the two rules is refused rather
than converted.

`CG-CITE/1` (`citationVerdict`, same module) returns exactly one relation:

| Relation | Meaning |
|---|---|
| `identified` | corpus, algorithm, digest and scope agree |
| `algorithm-missing` | the citation names no algorithm |
| `algorithm-unknown` | the algorithm is not one this build compares |
| `unknown-corpus` | the corpus is not in the registry supplied |
| `algorithm-mismatch` | the corpus is defined under another rule |
| `malformed-digest` | not 64 hex characters after normalization |
| `digest-mismatch` | the registered digest differs |
| `scope-mismatch` | a scoped digest cited without its scope |

Only `identified` is a pass, and it says the citation identifies its corpus —
never that the corpus is correct, complete or endorsed. Stated limit: this
fetches nothing and recomputes nothing; it decides whether a citation names
something a reader can look up, which is the question a cross-citation gets
wrong.

The citation rule runs as a command too, so it is checkable without importing a
module: `node scripts/corpus-pin.mjs --citation <citation.json|inline-json>
--registry <registry.json>` prints the relation and exits 0 only on
`identified`, 2 on every refusal. A citation that names another corpus is not
partially right — it points elsewhere — so there is no partial exit code to
misread.

That is the whole annex surface we would argue for. A corpus contribution is
useful only if it keeps the same discipline: fixed bytes, manifest-locked,
replayable with one command, negatives included, and a version pin, so a
divergence is reproducible rather than anecdotal. A refresh rule is useful in
the same way only if it can be run: the tables above are modules with tests, not
paragraphs a reviewer has to interpret.

## Boundary

No network in the modules except through injected functions. No private key in
this repository. No broadcast. `VERIFIED` is a claim about evidence, never about
safety, and the spend ledger is explicit about what it cannot see.
