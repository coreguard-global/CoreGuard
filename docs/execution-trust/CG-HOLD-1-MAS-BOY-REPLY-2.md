# Reply to Mas Boy — execution-enforcement negative evidence (CG-EXEC/1)

Status: ready-to-send founder reply. Not posted externally. No review approval,
audit result, partnership, or production adoption is claimed. Mas Boy has not
yet confirmed any result of this change.

## Email

Subject: CG-HOLD / CG-TEMPORAL update — execution boundary and negative side-effect evidence

Hi Mas,

Thank you for pushing on the one point that decision-level tests cannot answer on
their own: proving that a refused action did not reach the downstream executor.
You were right. Returning HOLD was never enough evidence by itself.

I have now added a reference execution-enforcement boundary (`CG-EXEC/1`) and
updated the `CG-TIME-001` document so it matches what is actually implemented.
The old "PROPOSED, not implemented" status is gone. I kept the limits explicit:
this is still an offline, in-process reference with a local JSON execution
store, not a production enforcement service or a distributed lock.

The boundary sits immediately before the executor and re-checks everything
after the decision layer:

- A gate `DENY` is refused before any authorization handling. A gate `HOLD` is
  refused unless a valid direct-release or escalation-quorum authorization is
  presented.
- Direct approval and escalation quorum are separate authorization paths. Each
  validates its own evidence, frozen policy snapshot, quorum event, hold id,
  action hash, policy snapshot digest, and expiry.
- The clock is read before and immediately before execution. Invalid,
  unavailable, or rolled-back clock output returns HELD without calling the
  executor.
- The hold context is re-read immediately before execution. A state change,
  state-version change, action-hash mismatch, or expiry crossing returns HELD
  and releases the reservation. Zero executor calls.
- A persistent `IN_PROGRESS` reservation is written before the executor is
  invoked. A replay against the same boundary, a second boundary sharing the
  store, or a restarted boundary is refused without invoking the executor.

The negative side-effect tests are in
`test/integrations/hold-execution-boundary.test.mjs` (13 tests), with temporal
coverage in `test/integrations/hold-temporal-assurance.test.mjs` and
`test/integrations/cg-time-001.test.mjs`. The tests use a mock executor and a
test ledger and assert all of these together, not only the verdict:

- `executorCalls === 0`
- `ledger.balance` is unchanged
- `ledger.entries.length` is unchanged
- `partialWrites === 0`

That evidence is asserted separately for the direct-approval refusal path and
the escalation-quorum path, and for HOLD/DENY refusal, tampered action hash,
context mutation between precheck and execution, expiry crossing mid-flight,
replay after restart or against a second executor sharing the store, and a
store-write failure before execution.

For an executor that times out, throws, returns no enforcement receipt, or
returns a mismatched receipt, the boundary records `UNKNOWN` with
`executed: false`, `reconciliationRequired: true`, and does not upgrade a gate
`ALLOW` into success. A late reply does not change the record. The only path
from `UNKNOWN` to `ENFORCED` or `NOT_APPLIED` is an explicit reconciliation call
with matching authorization digest, status, and non-empty source. That
reconciliation evidence is shape-checked and recorded, not cryptographically
authenticated.

What this still does not establish, and I do not want to blur:

- It proves the boundary did not call the executor before every check passed.
  It cannot prove what an already-called external executor did.
- The execution store is a single JSON file with atomic replace and in-process
  checks. Separate processes writing concurrently are not coordinated.
- There is no live TSA, distributed ordering service, or externally audited
  witness root. An independent time witness in the record has local trust
  limits.
- Reconciliation evidence is caller-supplied and not authenticated by the
  reference.

Relevant commits on `main`:
- `21004a68` feat(hold): add execution enforcement boundary with negative side-effect evidence
- `2094708d` fix(hold): keep executor timeout timer referenced so UNKNOWN is recorded before shutdown

Documentation: `docs/execution-trust/CG-TIME-001-execution-time-authorization-validity.md`
(see the "Mas Boy requested-case map" section for direct pinned test links)
and `docs/CG-TEMPORAL-EVIDENCE.md`.

Focused commands to reproduce:

```text
node --test test/integrations/hold-execution-boundary.test.mjs
node --test test/integrations/hold-temporal-assurance.test.mjs
node --test test/integrations/cg-time-001.test.mjs
```

I would welcome your second-pass review, especially on whether any refusal path
can still reach the executor or leave a partial reservation behind. If you find
a gap, I will fix it or document it as a real limit. No approval or review
result is assumed from this message; I am only sharing what is now reproducible
on my side.

Best,
Eslam Hesham Ramadan Ebady
Founder, CoreGuard Global
https://github.com/coreguard-global/CoreGuard
https://eslamx.vercel.app/
