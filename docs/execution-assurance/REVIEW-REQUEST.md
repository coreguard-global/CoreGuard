# Scoped independent review request — CoreGuard Execution Assurance

Prepared for Matthew (BeyondGlobal / 0XCON). This is a request for a bounded
technical review, not for endorsement, investment or partnership.

## What is being reviewed

- **Baseline for comparison:** CoreGuard revision
  `8bd98d739f909d014850eeaf3b564c1f01188d18` from the CORE-SHIELD-001
  assessment. It is kept unchanged as the reference.
- **New revision:** the commit containing this document. The change is
  additive: an offline reference bundle and adversarial suite in
  `examples/execution-assurance/`, a hardened AER-1 approval-binding pack in
  `examples/aer1-approval-binding/`, and notes in
  `docs/EXECUTION-ASSURANCE.md` and
  `docs/AER1-APPROVAL-BINDING-PROFILE.md`.
- **Not in scope:** production deployment, KMS/HSM custody, Stripe/Base
  payment integration, high-availability storage, external audit or
  certification. None is claimed.

## What we ask

Review one scenario end to end: a CoreGuard authorization decision is emitted,
signed, bound to an AER-1 offer, accepted, executed and handed over, and a
third party with only the pack, an external trust anchor and out-of-band pins
re-verifies the chain. Tell us where the binding or fail-closed logic is
wrong, what a realistic attacker with one party's key can still do, and what
must change before a paid pilot.

## How to run it

Offline, Node built-ins only, no network, no key, no account. From the
repository root:

```bash
node examples/execution-assurance/run.mjs
```

Expected: the committed fixture verifies, the rebuild is byte-identical, and
28/28 adversarial cases match their expected outcome class.

Cold verification of the committed fixture uses the pins in
`examples/execution-assurance/expectations.json` (taken from the pinned
revision) and the external anchor at
`examples/execution-assurance/anchor/trust-anchor.json`:

```text
node examples/execution-assurance/verify.mjs examples/execution-assurance/pack \
  --trust-anchor examples/execution-assurance/anchor/trust-anchor.json \
  --trust-anchor-pin <sha256 from expectations.json> \
  --expected-manifest-sha256 <sha256 from expectations.json> \
  --now 2026-12-29T00:30:00Z
```

## Suggested review questions

1. Does the verifier ever trust a key, pin, time or "verified" flag from
   inside the evidence pack?
2. Can a validly signed execution be accepted when its tool call, argument,
   executor, nonce or expiry differs from the CoreGuard decision?
3. Does a HOLD decision, an expired decision, a future-dated record, a
   revoked or wrong-role key, or a replayed decision get rejected or failed?
4. What is the security boundary of the verifier-side consumed-decision set,
   and what would a durable replay store need to guarantee?
5. Which gaps in `docs/EXECUTION-ASSURANCE.md` would block a paid pilot?

## What this review is not

- It is not a request to approve CoreGuard as production-ready.
- It is not a claim that BeyondGlobal, 0XCON or Brennan Zambo is a partner,
  advisor, investor or customer.
- It is not a security audit or certification, and passing the offline suite
  is not proof that no mistakes exist.

## Next step after review

If the review finds the reference useful, we ask for one concrete referral to
a team with a real authorization-to-execution problem, or a bounded paid
evaluation under the model in
[COMMERCIAL-MODEL.md](COMMERCIAL-MODEL.md). Nothing beyond that is assumed.
