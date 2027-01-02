# CG-ZK/1 — Privacy Modes and Disclosure Policy v0.1

**Status**: SPECIFIED · policy engine IMPLEMENTED (`packages/zk-privacy/disclosure-policy.mjs`, tests `test/zk/disclosure-policy.test.mjs`; protocol status stays RESEARCH) · **Parent**: [`spec/CG-ZK-1.md`](CG-ZK-1.md)
**Terminology**: [`spec/zk-terminology.md`](zk-terminology.md) · **Inputs**: [`spec/zk-public-private-inputs-v0.1.md`](zk-public-private-inputs-v0.1.md)

Three modes, one engine, one rule: **nobody receives a disclosure the policy did not authorize, and the authorized set cannot be widened after sealing.**

---

## 1. The three modes

| Mode | Who sees what | Best fit | Explicit limit |
|---|---|---|---|
| **Selective Privacy** | each role gets the minimum: a predicate, a commitment, or nothing | enterprise reporting, counterparty checks, procurement | cannot hide what a chain publishes |
| **Full Private Execution** | witness stays with the proving party; verifier sees commitments and the claim predicate | competitive strategy, personal data, cross-border flows | cannot hide settlement, cannot prove what the circuit does not encode |
| **Adaptive Privacy** | the mode is resolved per role, per operation, per verifier | regulated deployments, multi-party deals | cannot grant an unauthorized disclosure; resolved set is digested |

Selective is the recommended starting mode: it has the smallest circuit surface, the clearest audit story, and the least risk of promising privacy the settlement layer cannot deliver.

---

## 2. Roles

| Role | Typical question | Default disclosure |
|---|---|---|
| **Owner** | "what exactly happened?" | full detail (they already hold the witness) |
| **Counterparty** | "was this authorized and within policy?" | predicates + commitments |
| **Accountant** | "is the spend inside the limit?" | limit predicate + policy hash |
| **Auditor / reviewer** | "is the claim bound and reproducible?" | binding facts + verdict record |
| **Network / chain** | "what must I settle?" | whatever the chain requires, nothing more |
| **CoreGuard** | "does the envelope bind?" | public inputs, verdicts, commitments |
| **Regulator (if any)** | "can compliance be demonstrated?" | policy-authorized predicates; never implied |

Regulator access is never assumed: it is a policy decision recorded by the owner, not a protocol default.

---

## 3. Disclosure policy (deterministic)

A policy is data, not code paths scattered through the product:

```text
Policy := {
  version,                       // digested into the envelope as policyHash
  roles: { [role]: Rule[] },
  jurisdictions?: { [code]: Rule[] },
  default: "DENY"                // no allow-by-default, ever
}

Rule := {
  field:     string,             // public input or disclosure slot
  form:      RAW | PREDICATE | COMMITMENT | RANGE | ABSENT,
  predicate?: string,            // required when form = PREDICATE
  scope?:    "per-operation" | "per-period" | "per-counterparty"
}
```

Resolution is a pure function: `(policy, role, family, mode, operation) → DisclosureSet`. Same inputs, same set, on every machine — which is what makes the disclosure auditable by a third party.

Rules:

1. **Default deny.** An unlisted role gets nothing.
2. **No widening after seal.** The resolved set is inside the envelope digest; modifying `disclosures` breaks `ENVELOPE_INVALID`.
3. **Predicates are exact strings.** `spend ≤ limit` and `spend < limit` are different disclosures.
4. **Forms are monotone downward only.** A role may receive `COMMITMENT` or `PREDICATE` where another receives `RAW`; never the reverse.
5. **Mode is not a role.** Switching the mode does not grant a role anything; the policy still decides.
6. **Every denial is recorded as a denial**, with the rule id that denied it — so a dispute is about a rule, not about memory.

---

## 4. Worked resolution

One operation, three roles, Selective Privacy:

| Field | Owner | Accountant | Auditor |
|---|---|---|---|
| amount | RAW | `PREDICATE: amount ≤ limit` | ABSENT |
| counterparty | RAW | `PREDICATE: in approved allow-list` | ABSENT |
| policy hash | RAW | COMMITMENT | COMMITMENT |
| receipt commitment | RAW | COMMITMENT | COMMITMENT |
| authorization binding | RAW | COMMITMENT | COMMITMENT |
| execution binding | RAW | ABSENT | COMMITMENT |
| verdict record | RAW | RAW | RAW |

Note what the auditor gets: everything needed to check *that the claim is bound*, and nothing needed to learn *the business*. That is the whole design goal in one table.

---

## 5. Interaction with the privacy/confidentiality/zero-knowledge split

- **Privacy** is delivered by this policy engine + public-input hygiene. It exists today at the envelope level, and its guarantees are those of *withholding*, not of cryptography.
- **Confidentiality** is delivered by storage and transport controls outside this protocol. The policy engine never claims to encrypt anything.
- **Zero knowledge** is delivered by a circuit + prover + verifier, and only for the specific statement the circuit encodes. The only backend is the self-reviewed PSL policy circuit for `PRIVATE_SPENDING_LIMITS`; no zero-knowledge claim is made (`zkClaim: NONE`) and other families have no backend. Without a reviewed backend for the operation's family, a `PREDICATE` disclosure is a *claim*, not a proof.

That last sentence is the one to keep in mind in every sales conversation: **a predicate without a proof backend is an assertion by the data holder**, and the protocol says so.

---

## 6. Failure and dispute behaviour

| Situation | Behaviour |
|---|---|
| role not in policy | denial recorded; no partial disclosure |
| policy version not found | refusal; `POLICY_MISMATCH` at verification |
| two policies claim the same role | highest `version` wins only if both are committed; otherwise refusal |
| disclosure set edited after sealing | `ENVELOPE_INVALID` |
| verifier asks for more than policy allows | refusal recorded with the rule id; never a silent partial answer |

---

## 7. Open decisions

| ID | Question |
|---|---|
| `DEC-ZK-020` | Is a jurisdiction dimension part of v0.1, or does it wait for a real deployment? |
| `DEC-ZK-021` | Are denial records stored by CoreGuard or by the verifier operator? (linkage risk vs auditability) |
| `DEC-ZK-022` | Does Adaptive Privacy need a separate committee-approved policy, or one owner policy with role rules? |
| `DEC-ZK-023` | How is a policy rotation announced so that old envelopes are refused predictably? |

*End of Privacy Modes and Disclosure Policy v0.1 — SPECIFIED; disclosure policy engine IMPLEMENTED; protocol status RESEARCH, zkClaim NONE.*
