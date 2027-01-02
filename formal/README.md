# Formal model — CG-ZK/1 binding

Two files: `CGZK1.tla` (the model) and `CGZK1.cfg` (the constants and the invariants TLC checks). They cover one thing well — the binding layer, which is the part of this protocol that exists — and nothing about cryptography, which would be a model of an assumption rather than of a design.

## What is modelled

- a **seal**: six domain fields (chain, network, protocol version, policy hash, receipt commitment, circuit version) collapse into one digest;
- a **verify**: the digest is recomputed, and the expectation's named fields are compared one by one;
- the **verdict**: `VERIFIED` exactly when the digest is consistent and every named field matches, otherwise `INVALID`;
- the **proof axis**: a constant `NOT_PROVEN`, because the envelope gate has no integrated backend (the scoped PSL circuit exists separately and is self-reviewed only).

Digests are tuples and injectivity is stated as an invariant, which is the assumption the implementation makes about SHA-256. A collision is out of scope here and belongs to a hash assumption, not to the binding logic.

## What is checked

| Invariant | The sentence it turns into a check |
|---|---|
| `TypeOK` | The state never leaves the declared shape; there is no fifth verdict |
| `VerifiedImpliesDigest` | A verified envelope always has a digest matching its own domain |
| `VerifiedImpliesFields` | A verified envelope matched every field the caller named |
| `ProofAxisNeverUpgrades` | No action can record a proven verdict |
| `VerdictIsClosed` | No third value meaning "probably" |
| `EmptyExpectationBindsNothing` | Checking nothing reduces to digest consistency — and nothing more |
| `DecisionProcedureSound` | Over **every** domain × every expectation in the model, the verdict is `VERIFIED` iff digest and named fields match (bi-implication, not one direction) |
| `DigestsInjective` | Two envelopes with one digest carry the same six fields |
| `SealIsSelfConsistent` | Sealing cannot produce an envelope that fails its own digest |

The last of these is deliberately trivial: it is the model's own smoke test, and a model whose smoke test fails is not worth reading.

## The run, recorded

Model checked with TLC 2.16 on Eclipse Temurin 21, using the configuration in `CGZK1.cfg` (two chains, two networks, single-valued policy, receipt, protocol and circuit):

- **4,096 distinct states**, complete graph search, depth 3;
- **1,064,964 states generated**, 0 left on the queue;
- **no invariant violated**;
- collision-probability estimate for the fingerprint set: 2.3 × 10⁻¹².

Complete, not sampled: TLC reported the queue empty and the search finished in five seconds.

## What the model does not prove

- It does not prove the cryptography. The binding model contains none; the scoped PSL backend is outside this model.
- It does not prove the canonicalisation matches another language's. That is what the conformance corpus is for.
- It does not prove the receipt is authentic, the policy was applied, or the chain state exists. Those are outside the envelope.
- It does not prove anything about timing, side channels or disclosure leakage.

A model that says what it excludes is a tool. One that doesn't is a slide.

## Reproducing it

Any TLA+ toolbox or the TLC jar runs the pair directly: `CGZK1.tla` with `CGZK1.cfg`, module name `CGZK1`. The constants are the whole configuration; adding a chain or a policy hash widens the model without touching the specification, which is the property that makes the model worth extending rather than rewriting.

When a binding rule changes, the model changes with it in the same commit — and if the change makes an invariant fail, the invariant was doing its job.
