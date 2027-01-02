# Memo — predicates, commitments and the audit file

**To:** an assurance practitioner reviewing a payment or agent-authorisation system that uses CG-ZK/1
**From:** the protocol maintainers
**Subject:** whether a predicate plus a commitment can stand in an audit file, and what the file still needs
**Status:** position paper. Not legal advice, not a legal opinion, and not an audit.

## The question, stated plainly

An auditor's file has always contained source documents: the invoice, the statement, the ledger extract, the approval email. A privacy protocol proposes to replace some of those with a **commitment** (a binding digest of data the auditor never sees) and a **predicate** (a statement such as "the amount was under the approved limit" or "the counterparty was on the allowlist").

The question a bank's auditor actually asks is not "is the cryptography sound". It is: **does this give me sufficient appropriate evidence to support the assertion, and can I reproduce that conclusion a year later?**

## What a commitment is, and is not

A commitment is **evidence of integrity, not evidence of truth**. It proves that the record the auditor examines later is the record that existed at the time — provided someone trustworthy pinned the digest and the auditor can show the pin was not altered.

It does **not** prove that the underlying amount, counterparty or approval was correct at origination. That still comes from the source system, and a commitment without a source system is a number with a hash in front of it.

A predicate is **evidence of a rule's outcome, not of the underlying data**. "Amount ≤ limit" is a fact about a computation. Whether the limit was the right limit, and whether the amount was real, are separate assertions that need separate evidence.

## Assertions, and what each one needs

| Audit assertion | Predicate + commitment alone | What still closes the gap |
|---|---|---|
| **Occurrence** — the transaction happened | No | Source system record, counterparty confirmation, or a settlement reference |
| **Completeness** — nothing was omitted | No: a proof about one item says nothing about the population | Population extract and reconciliations; aggregation with a published counting rule |
| **Accuracy** — amounts and identifiers are right | Partly: the predicate evaluates on committed inputs | The commitment's opening to the auditor under a controlled disclosure, or an agreed third-party attestation |
| **Cut-off** — recorded in the right period | Partly: the envelope carries a policy and circuit version, not a clock | Timestamp authority or a settlement-time anchor |
| **Classification** — the right category and counterparty | Partly: allowlist membership is provable | The allowlist itself, its governance and its version history |
| **Authorisation** — the right person approved | Partly: an authorisation predicate can be proven | Delegation records, role definitions, and the HR/IdP source of truth |

The pattern is consistent: a proof can carry an assertion about a **rule**, but never about the **population**, the **clock** or the **source of truth**. Those three are where an audit file is actually made.

## What a file needs beyond the envelope

1. **A pinning record.** Which digest, pinned by whom, at what time, with what authority. Without this the commitment is decorative.
2. **A control description.** Who can seal, who can verify, what happens on failure, and whether a missing proof blocks the transaction or merely logs it. A gate that logs and proceeds is not a control.
3. **A disclosure procedure.** How the auditor obtains the opening of a commitment, under whose authority, with what logging, and how that disclosure is itself evidenced. A commitment nobody can open is unusable; one anybody can open is not privacy.
4. **Reproducibility.** The verifier version, the circuit version, the policy hash and the tool that reproduces the verdict. An auditor who cannot re-run the check in two years has a screenshot.
5. **Retention and deletion.** Evidence that survives the retention period, and a deletion story that does not destroy the audit trail. These collide, and the collision has to be resolved in writing before a pilot, not after.
6. **An independence story.** Whether the verifier is operated by the audited entity, the counterparty, or a third party — and what the auditor does when those disagree.

## Where the approach genuinely helps

- **Data minimisation as evidence.** The auditor examines predicates and commitments instead of raw personal data, which is a smaller breach surface and a smaller data-protection footprint.
- **Cross-border and third-party checks.** A counterparty can confirm a predicate without receiving the underlying data — the case where privacy and assurance actually pull in the same direction.
- **Tamper evidence.** A pinned digest catches after-the-fact edits to the record set, which is exactly the failure mode auditors find hardest to detect.

## Where it does not, today

- **No settled treatment.** No standard currently says "a predicate satisfies this assertion". An auditor signing off on it is exercising judgement, possibly for the first time, and that is a cost to them.
- **No auditor tooling.** Verification has to be runnable by someone who is not the engineering team, with an interface an assurance file can cite.
- **Completeness remains unsolved.** A proof about one operation cannot prove the population is complete. Aggregation helps and is not built.
- **Key and role custody.** An authorisation predicate is only as good as the keys behind it, and key custody is an IT-general-controls question, not a cryptography question.

## What we would ask a firm to examine first

A single, narrow engagement: take one control — "no payment above the delegated limit without the required approval" — and ask whether a predicate plus a pinned commitment, with the disclosure procedure written down, supports the assertion for a sample period. If the answer is "not on its own", the follow-up question is more valuable than a yes: **what would have to be true for it to count?**

That answer is the specification's next revision. It is not something this repository can write for you.

## What this memo does not say

It does not say a CG-ZK/1 deployment has been audited, reviewed or accepted by any firm. It does not say a predicate satisfies any particular standard. The envelope gate itself consumes no circuit, prover or verifier; a scoped, self-reviewed PSL policy circuit (`PRIVATE_SPENDING_LIMITS` only) exists separately, with no independent review, protocol status `RESEARCH` and `zkClaim: NONE`. No cryptographic assurance claim is being made at all — the memo is about the shape of the evidence, which is the part that has to be designed before the cryptography is worth building.
