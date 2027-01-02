# Reviewer kit — CG-ZK/1 in twenty minutes

Six files, three questions each. If you only have twenty minutes, read them in this order and answer the questions out loud; the answers are the review.

The rule for this kit: **the code is the claim, the documents are the description.** Where they disagree, the code is right and the document is a defect.

---

## 1. `packages/zk-privacy/index.mjs` (8 minutes)

The only executable claim in the protocol: a canonical envelope, three tagged digests, identity pinning, public-input hygiene, and a closed set of refusal codes.

- **Is the canonicalisation total?** Two honest parties must not be able to disagree about the bytes. Look for key ordering, number handling, unicode, and anything that could differ between languages.
- **Can a digest be confused with another digest?** Envelope, domain and public inputs are separately tagged. Is the tag inside the hash input, or just in the field name?
- **Does `verifyEnvelope` ever return a passing verdict it has not earned?** Search every `return` for the value it produces when a check fails. One early return without a code is a finding.

## 2. `test/zk/zk-privacy.test.mjs` (3 minutes)

Ten negative controls: tampered envelope, wrong receipt, wrong policy, cross-chain replay, circuit-version drift, unknown family, unregistered system, missing digest, L4 claim without a backend, witness in public inputs.

- **Can each control fail?** A control that cannot fail is decoration. Check that the expectation is an exact code, not "not undefined".
- **Is anything asserted twice?** Duplicated expectations hide a missing one.
- **Is the positive path tested as carefully as the refusals?** A system that refuses everything passes a refusal suite.

## 3. `spec/zk-proof-envelope-v0.1.md` (4 minutes)

Read it **against** the module, not before it.

- **Does every rule in the document exist in the code?** A normative sentence with no test is a wish.
- **Does the document promise anything the code cannot do?** The status table must not soften "no backend".
- **Is the domain described as six fields, and enforced as six?** Five plus a comment is a finding.

## 4. `test/zk/leakage.test.mjs` (2 minutes)

- **Which surfaces are scanned?** Envelope, errors, metadata, CLI output. What is missing — and is timing declared `NOT_MEASURED` rather than asserted?
- **Is the sentinel realistic?** A witness value that cannot appear in the surface proves nothing.
- **Would a low-entropy value slip through?** A six-digit amount hashed is still a six-digit amount.

## 5. `conformance/vectors.v0.1.json` (2 minutes)

- **Is the corpus generated or typed?** Generated means it cannot describe behaviour the code lacks.
- **Is there a vector for the unbound-but-valid class?** Valid-looking proof bytes must still produce `NOT_PROVEN`.
- **Would a second implementation know what to compare?** Field names, code strings, digest tags.

## 6. `docs/KNOWN-GAPS.md` (1 minute)

- **Are the gaps generated from measurement, or written by hand?** The page should say where each number came from.
- **Is any gap missing?** A gaps page that lists only the cheap gaps is marketing.
- **Does it promise a date?** It must not.

---

## What a useful finding looks like

A code (`ENVELOPE_INVALID`), a shape of input that produces the wrong result, the value you expected, and the sentence you would put in the specification instead. Attach the smallest envelope that shows it.

A finding without a repro is a concern. A concern is welcome, but it cannot be triaged, and this protocol would rather have three repros than thirty concerns.

## What is not in scope

The envelope gate has no circuit, prover or verifier; the only backend is the self-reviewed scoped PSL policy circuit (`PRIVATE_SPENDING_LIMITS` only), and no independent review exists. The prepared external review request and the internal pre-audit findings (including post-review remediation status) are in `docs/security/ZK-PSL-DISCLOSURE-REVIEW-PACKAGE.md` and `docs/security/ZK-PSL-DISCLOSURE-SELF-REVIEW.md`; independent review status stays `NOT_PERFORMED`. An attack on the proof layer is welcome as a design argument, and an attack on the PSL circuit is welcome as a concrete finding — everything else is still answered with "not built".

## Where to send it

The two threads that exist for this are the binding review and the leakage review. If you are reading this kit, you already have the files; the public threads are the record, so a finding posted there is worth ten sent privately.
