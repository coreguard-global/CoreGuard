import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { verifyHandover, verdictDigest, canonicalJson } from "../../packages/handover-observer/observer.mjs";
import { decide } from "../../packages/handover-observer/receiver.mjs";
import { buildDecisionTrace, compareDecisionTraces } from "../../packages/handover-observer/trace.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "..", "fixtures", "handover");
const ZAMBACk = readFileSync(join(FIXTURES, "zamback-e2ef637d.json"), "utf8");
const ADCTX = readFileSync(join(FIXTURES, "adctx-60b51198.json"), "utf8");
const OBSERVER = { observer: "test-observer", readAt: "2026-11-27T12:00:00.000Z" };

test("the 41-step handover recomputes from its own bytes", () => {
  const v = verifyHandover(ZAMBACk, {
    ...OBSERVER,
    expectedId: "e2ef637d-663e-4020-bdc9-c69fbb1fa4de",
  });
  assert.equal(v.outcome, "verified");
  assert.equal(v.coverage.steps, 41);
  assert.equal(v.coverage.receiptsVerified, 41);
  assert.equal(v.coverage.receiptsFailed, 0);
  assert.equal(v.coverage.operationsNotChecked, 1);
  assert.equal(v.merkle.declared, "seq-output-v1");
  assert.equal(v.merkle.ok, true);
  assert.equal(v.workflowReceipt.outcome, "verified");
  assert.equal(v.workflowReceipt.metadataHash.present, true);
  assert.equal(v.workflowReceipt.metadataHash.preimageChecked, true);
  assert.equal(v.workflowReceipt.metadataHash.matched, true);
  assert.ok(!v.notChecked.some((n) => n.scope === "steps_digest" || n.scope === "workflow-close metadata_hash"));
  assert.equal(v.checks.filter((c) => !c.ok).length, 0);

  // A wrong declared steps_digest must fail the outcome itself, not just add a
  // failed check next to a `verified` record: decide() reads the outcome only.
  const drifted = JSON.parse(ZAMBACk);
  drifted.steps_digest = `sha256:${"0".repeat(64)}`;
  const dv = verifyHandover(JSON.stringify(drifted), OBSERVER);
  assert.equal(dv.checks.find((c) => c.id.includes("steps_digest"))?.ok, false);
  assert.equal(dv.outcome, "verification_failed");
  assert.equal(decide(dv).decision, "reject");
});

test("a refused step keeps its verified receipt bytes and its not_checked operation", () => {
  const v = verifyHandover(ZAMBACk, OBSERVER);
  const step = v.steps.find((s) => s.index === 18);
  assert.equal(step.status, "refused");
  assert.equal(step.outcome, "not_checked");
  assert.equal(step.digest.ok, true);
  assert.equal(v.outcome, "verified");
  assert.ok(v.notChecked.some((n) => n.scope.includes("step[18]")));
});

test("the 4-step handover proceeds under the default receiver policy", () => {
  const v = verifyHandover(ADCTX, {
    ...OBSERVER,
    expectedId: "60b51198-98fa-40c1-be0c-5566eded0feb",
  });
  assert.equal(v.outcome, "verified");
  assert.equal(v.coverage.receiptsVerified, 4);
  assert.equal(v.coverage.operationsNotChecked, 0);
  assert.equal(v.merkle.ok, true);
  assert.equal(decide(v).decision, "proceed");
});

test("the refused handover holds, not rejects: integrity is not the operation", () => {
  const v = verifyHandover(ZAMBACk, OBSERVER);
  const d = decide(v);
  assert.equal(d.decision, "hold");
  assert.ok(d.reasons.some((r) => r.includes("did not complete")));
});

test("one changed byte in a receipt is a failed verification", () => {
  const bundle = JSON.parse(ZAMBACk);
  const decoded = Buffer.from(bundle.steps[0].canonical_bytes_base64, "base64");
  decoded[0] ^= 0x01;
  bundle.steps[0].canonical_bytes_base64 = decoded.toString("base64");
  const v = verifyHandover(JSON.stringify(bundle), OBSERVER);
  assert.equal(v.outcome, "verification_failed");
  assert.equal(v.steps[0].outcome, "verification_failed");
  assert.equal(decide(v).decision, "reject");
});

test("a duplicate member name is refused before any value is trusted", () => {
  const tampered = ZAMBACk.replace('"id":"', '"id":"00000000-0000-0000-0000-000000000000","id":"');
  const v = verifyHandover(tampered, OBSERVER);
  assert.equal(v.outcome, "verification_failed");
  assert.ok(v.checks.some((c) => c.id.includes("duplicate") && !c.ok));
});

test("an unexpected handover id fails the binding", () => {
  const v = verifyHandover(ADCTX, { ...OBSERVER, expectedId: "00000000-0000-4000-8000-000000000000" });
  assert.equal(v.outcome, "verification_failed");
});

test("a missing schema-0.4 metadata_hash fails rather than passing quietly", () => {
  const bundle = JSON.parse(ADCTX);
  delete bundle.workflow_receipt.metadata_hash;
  const v = verifyHandover(JSON.stringify(bundle), OBSERVER);
  assert.equal(v.workflowReceipt.metadataHash.present, false);
  assert.equal(v.outcome, "verification_failed");
});

test("the verdict digest is deterministic and covers the whole verdict", () => {
  const a = verifyHandover(ADCTX, OBSERVER);
  const b = verifyHandover(ADCTX, OBSERVER);
  assert.equal(a.verdictDigest, b.verdictDigest);
  assert.equal(verdictDigest(a), a.verdictDigest);
  const c = verifyHandover(ADCTX, { ...OBSERVER, readAt: "2026-11-27T12:00:01.000Z" });
  assert.notEqual(a.verdictDigest, c.verdictDigest);
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test("an unreadable observer outcome asks for evidence, never proceeds", () => {
  const v = verifyHandover("", OBSERVER);
  assert.equal(v.outcome, "unavailable");
  assert.equal(decide(v).decision, "request_more_evidence");
});

test("a bundle with no graph.aer is judged and the missing draft is recorded", () => {
  const v = verifyHandover(ADCTX, OBSERVER);
  assert.equal(v.handover.draft, null);
  assert.ok(v.notChecked.some((n) => n.scope === "handover draft"));
  assert.equal(v.outcome, "verified");
});

test("the decision trace records both decisions, the verdict digest and the mover", () => {
  const z = verifyHandover(ZAMBACk, OBSERVER);
  const zTrace = buildDecisionTrace(z, decide(z));
  assert.equal(zTrace.trace_version, "CG-HANDOVER-TRACE/1");
  assert.equal(zTrace.verdict_digest, z.verdictDigest);
  assert.equal(zTrace.decision_before.decision, "proceed");
  assert.equal(zTrace.decision_after.decision, "hold");
  assert.equal(zTrace.changed, true);
  assert.match(zTrace.reason, /step 18/);
  assert.equal(zTrace.simulated, true);
  assert.equal(zTrace.receiver_kind, "our_own_policy");
  assert.match(zTrace.receiver_note, /not an independent agent/);
  assert.equal(zTrace.mover.kind, "step");
  assert.equal(zTrace.mover.index, 18);
  assert.equal(zTrace.mover.receipt_id, "d36b7021-90eb-4a1f-9ea4-60d5bc45540b");
  assert.equal(zTrace.mover.outcome, "not_checked");
  assert.equal(zTrace.mover.status, "refused");

  const a = verifyHandover(ADCTX, OBSERVER);
  const aTrace = buildDecisionTrace(a, decide(a));
  assert.equal(aTrace.decision_before.decision, "proceed");
  assert.equal(aTrace.decision_after.decision, "proceed");
  assert.equal(aTrace.changed, false);
  assert.equal(aTrace.reason, null);
  assert.equal(aTrace.mover, null);

  // Line-by-line comparison: same trace matches itself; a different mover is a
  // DIVERGENT finding, not an error.
  assert.equal(compareDecisionTraces(zTrace, zTrace).verdict, "IDENTICAL");
  // Rephrasing the reason is context, not a divergence: same decisions and same mover.
  const reworded = { ...zTrace, reason: "step 18 refused, so the receiver holds" };
  const rewordedCmp = compareDecisionTraces(zTrace, reworded);
  assert.equal(rewordedCmp.verdict, "IDENTICAL");
  assert.equal(rewordedCmp.rows.find((r) => r.field === "reason").status, "DIFF");
  // A different mover still diverges, and a different handover cannot compare.
  const other = { ...zTrace, mover: { ...zTrace.mover, index: 19, receipt_id: "00000000-0000-0000-0000-000000000000" } };
  assert.equal(compareDecisionTraces(zTrace, other).verdict, "DIVERGENT");
  const policySplit = compareDecisionTraces(zTrace, { ...zTrace, decision_after: { decision: "proceed", reasons: [] } });
  assert.equal(policySplit.verdict, "POLICY_DIVERGENT");
  assert.match(policySplit.basis, /mover provenance only/);
  assert.equal(compareDecisionTraces(zTrace, { ...zTrace, handover_id: "x" }).verdict, "INCOMPARABLE");

  // Rot guard: recompute each committed trace from its own bytes, then bind it
  // to the README pin and to the before/after decision it claims. An edit to
  // the JSON, the README or a decision field fails here instead of drifting.
  const evidence = join(HERE, "..", "..", "evidence", "handover-observer");
  const readme = readFileSync(join(evidence, "README.md"), "utf8");
  const pinned = [
    ["trace-zamback-e2ef637d.json", "zamback", "proceed", "hold", "step", 18],
    ["trace-adctx-60b51198.json", "adctx", "proceed", "proceed", null, null],
  ];
  for (const [file, label, before, after, moverKind, moverIndex] of pinned) {
    const committed = JSON.parse(readFileSync(join(evidence, file), "utf8"));
    const { trace_digest, ...body } = committed;
    const recomputed = `sha256:${createHash("sha256").update(Buffer.from(canonicalJson(body), "utf8")).digest("hex")}`;
    assert.equal(recomputed, trace_digest, `${file}: trace_digest does not recompute`);
    assert.ok(readme.includes(`- ${label} trace \`${trace_digest}\``), `${file}: README pin is missing or stale`);
    assert.equal(committed.decision_before.decision, before, `${file}: decision_before drifted`);
    assert.equal(committed.decision_after.decision, after, `${file}: decision_after drifted`);
    assert.equal(committed.mover?.kind ?? null, moverKind, `${file}: mover kind drifted`);
    assert.equal(committed.mover?.index ?? null, moverIndex, `${file}: mover index drifted`);
  }

  // The committed comparison against Zambo's third-party trace is evidence too:
  // its left side is our trace, and the one disagreement is the mover.
  const comparison = JSON.parse(readFileSync(join(evidence, "comparison-zamback-rambo.json"), "utf8"));
  const ourTrace = JSON.parse(readFileSync(join(evidence, "trace-zamback-e2ef637d.json"), "utf8"));
  assert.equal(comparison.spec, "CG-HANDOVER-TRACE-COMPARE/1");
  assert.equal(comparison.left.trace_digest, ourTrace.trace_digest);
  assert.equal(comparison.verdict, "DIVERGENT");
  assert.equal(comparison.rows.length, 5);
  assert.deepEqual(comparison.rows.filter((r) => r.status !== "MATCH").map((r) => r.field), ["reason", "mover"]);
  assert.equal(comparison.left.mover.index, 18);
  assert.match(comparison.right.trace_sha256, /^sha256:[0-9a-f]{64}$/);

  // The rerun after #161/#162 keeps one disagreement, and it is a policy one:
  // the commitment layer now matches, our receiver holds on step 18, his proceeds.
  const rerun = JSON.parse(readFileSync(join(evidence, "comparison-zamback-rerun-2026-11-28.json"), "utf8"));
  assert.equal(rerun.spec, "CG-HANDOVER-TRACE-COMPARE/1");
  assert.equal(rerun.left.trace_digest, ourTrace.trace_digest);
  assert.equal(rerun.verdict, "DIVERGENT");
  assert.deepEqual(rerun.rows.filter((r) => r.status !== "MATCH").map((r) => r.field), ["decision_after", "reason", "mover"]);
  assert.equal(rerun.right.decision_after, "proceed");
  assert.equal(rerun.right.mover, null);
  assert.match(rerun.right.trace_sha256, /^sha256:[0-9a-f]{64}$/);

  // The fresh rerun Zambo posted after #170 is committed as a file too.
  // Generated with the comparator at merge 26874728, it stays DIVERGENT:
  // decision_after is the only DIFF row and his side still records no mover.
  const freshRerun = JSON.parse(readFileSync(join(evidence, "comparison-zamback-rerun-26874728.json"), "utf8"));
  assert.equal(freshRerun.spec, "CG-HANDOVER-TRACE-COMPARE/1");
  assert.equal(freshRerun.left.trace_digest, ourTrace.trace_digest);
  assert.equal(freshRerun.right.origin, "https://gist.github.com/zambodotdev/a4649b30c9aad8d74b030891907a082f");
  assert.equal(freshRerun.right.trace_sha256, "sha256:e033e856c0e8492695808bc948c59aafe8be34ab26b415d621408a9b338f2720");
  assert.equal(freshRerun.verdict, "DIVERGENT");
  assert.equal(freshRerun.basis, "mover provenance only; reason wording never decides the label");
  assert.deepEqual(freshRerun.rows.filter((r) => r.status === "DIFF").map((r) => r.field), ["decision_after"]);
  assert.deepEqual(freshRerun.rows.filter((r) => r.status !== "MATCH").map((r) => r.field), ["decision_after", "reason", "mover"]);
  assert.equal(freshRerun.right.decision_after, "proceed");
  assert.equal(freshRerun.right.mover, null);

  // Pin the comparison file itself, not just the traces it cites. A byte edit
  // to the record, or a stale README pin, now fails the same guard.
  const freshBytes = readFileSync(join(evidence, "comparison-zamback-rerun-26874728.json"));
  const freshDigest = `sha256:${createHash("sha256").update(freshBytes).digest("hex")}`;
  assert.equal(freshDigest, "sha256:115257310f05356db52c371115496de4fd9c2636fc90a4eb0fbc8f3e7e620880");
  assert.ok(readme.includes(`- zamback fresh-rerun comparison (26874728) \`${freshDigest}\``));
});

test("POLICY_DIVERGENT is decided by mover provenance, never by reason wording", () => {
  const v = verifyHandover(ZAMBACk, OBSERVER);
  const zTrace = buildDecisionTrace(v, decide(v));
  const policyRight = {
    ...zTrace,
    decision_after: { decision: "proceed", reasons: [] },
    reason: null,
  };
  const split = compareDecisionTraces(zTrace, policyRight);
  assert.equal(split.verdict, "POLICY_DIVERGENT");
  assert.equal(split.rows.find((r) => r.field === "mover").status, "MATCH");
  assert.equal(split.rows.find((r) => r.field === "decision_after").status, "DIFF");

  // Prose that names a mover must not create or change the label.
  const noisy = compareDecisionTraces(
    { ...zTrace, reason: "steps_digest mismatch" },
    { ...policyRight, reason: "step 18 (d36b7021-90eb-4a1f-9ea4-60d5bc45540b) refused" },
  );
  assert.equal(noisy.verdict, "POLICY_DIVERGENT");
  assert.equal(noisy.rows.find((r) => r.field === "reason").status, "DIFF");

  // The gist case: one complete record and one proceed/null/null record. A null
  // mover is a missing record, not a policy disagreement, however the prose reads.
  const rambo = {
    ...zTrace,
    decision_after: { decision: "proceed", reasons: [] },
    changed: false,
    mover: null,
    reason: null,
  };
  assert.equal(compareDecisionTraces(zTrace, rambo).verdict, "DIVERGENT");
  assert.equal(compareDecisionTraces(zTrace, { ...rambo, reason: "step 18 (d36b7021-90eb-4a1f-9ea4-60d5bc45540b) refused" }).verdict, "DIVERGENT");

  // An absent mover field with a reason that looks like one is still incomplete.
  const incomplete = { ...zTrace };
  delete incomplete.mover;
  const incompleteCmp = compareDecisionTraces(zTrace, incomplete);
  assert.equal(incompleteCmp.rows.find((r) => r.field === "mover").status, "ONE_SIDED");
  assert.equal(incompleteCmp.verdict, "DIVERGENT");
});

test("identical reason wording with different movers still splits on the mover", () => {
  const v = verifyHandover(ZAMBACk, OBSERVER);
  const left = buildDecisionTrace(v, decide(v));

  // The trap this row exists for: the right trace carries the left's reason
  // string byte for byte, so a comparator that read prose would see agreement.
  // Its structured mover is a different record entirely (the steps_digest
  // commitment, in findMover's own output shape) and its policy proceeds.
  const right = {
    ...left,
    decision_after: { decision: "proceed", reasons: [left.reason] },
    reason: left.reason,
    changed: true,
    mover: {
      kind: "commitment",
      scope: "steps_digest",
      index: null,
      receipt_id: null,
      outcome: v.outcome,
      status: v.handover?.status ?? null,
      reason: left.reason,
    },
  };
  const cmp = compareDecisionTraces(left, right);

  // Assertion 1: the label follows the structured mover field alone.
  // Identical wording does not force agreement; the mover split decides.
  assert.equal(cmp.rows.find((r) => r.field === "reason").status, "MATCH");
  assert.equal(cmp.rows.find((r) => r.field === "mover").status, "DIFF");
  assert.equal(cmp.verdict, "POLICY_DIVERGENT");

  // Assertion 2: the output carries its provenance basis, verbatim.
  assert.equal(cmp.basis, "mover provenance only; reason wording never decides the label");

  // Control: reword the right reason and change nothing else; the label
  // does not move. Wording is inert in both directions.
  const reworded = compareDecisionTraces(left, { ...right, reason: "a differently worded summary of the same record" });
  assert.equal(reworded.rows.find((r) => r.field === "reason").status, "DIFF");
  assert.equal(reworded.verdict, "POLICY_DIVERGENT");
});

// The declared-policy check, from the thread's four cases plus the three that
// followed: a receiver that declares hold/carry should be checked against its
// own declaration before any two traces are compared. Every synthetic input is
// labelled; the real ones run the shipped pipeline end to end.
import { checkDeclaredPolicy } from "../../packages/handover-observer/trace.mjs";

const zambaVerdict = verifyHandover(ZAMBACk, { ...OBSERVER, expectedId: "e2ef637d-663e-4020-bdc9-c69fbb1fa4de" });
const zambaTrace = buildDecisionTrace(zambaVerdict, decide(zambaVerdict));
const adctxVerdict = verifyHandover(ADCTX, OBSERVER);
const adctxTrace = buildDecisionTrace(adctxVerdict, decide(adctxVerdict));

test("declared policy: carry, held on a step that was not accepted, is a mismatch", () => {
  assert.equal(zambaTrace.decision_after.decision, "hold");
  assert.equal(zambaTrace.mover.kind, "step");
  assert.equal(checkDeclaredPolicy("carry", zambaTrace, zambaVerdict), "mismatch");
});

test("declared policy: hold, held on a step that was not accepted, is no mismatch", () => {
  assert.equal(checkDeclaredPolicy("hold", zambaTrace, zambaVerdict), "no mismatch");
});

test("declared policy: carry, held on an unchecked commitment, is no mismatch", () => {
  // Synthetic verdict: the shipped decide() and buildDecisionTrace() do the
  // work, but the notChecked entry is hand-built because no fixture isolates
  // the commitment gate.
  const synthetic = {
    outcome: "verified",
    handover: { id: "synthetic-steps-digest", status: "accepted" },
    steps: [{ index: 1, receiptId: "r1", outcome: "verified", status: "accepted" }],
    merkle: { ok: true },
    workflowReceipt: { outcome: "verified" },
    notChecked: [{ scope: "steps_digest", reason: "not_checked", detail: "synthetic: no published preimage rule" }],
    issuerClaims: { receiptChecks: { checked: 1, not_checked: 1 } },
  };
  const decision = decide(synthetic);
  const trace = buildDecisionTrace(synthetic, decision);
  assert.equal(trace.decision_after.decision, "hold");
  assert.equal(trace.mover.kind, "commitment");
  assert.equal(trace.mover.scope, "steps_digest");
  assert.equal(checkDeclaredPolicy("carry", trace, synthetic), "no mismatch");
});

// Replacement fixtures for a proposed single-row variant that conflated two
// cases. Synthetic, in the shipped trace shape; nothing in the shipped observer
// pushes a `steps_digest` notChecked entry or `reason === "not_checked"` today,
// and `not_checked` is not required. Matching is by scope; only `outside_scope`
// is skipped. `carry` is about steps, not commitments. These were added instead
// of the single bad row; the earlier cases above are untouched.

test("declared policy: in-scope not_attempted entry that caused the hold is no mismatch (scope matching, not prose)", () => {
  const verdict = {
    steps: [{ index: 1, outcome: "verified" }],
    notChecked: [{ scope: "steps_digest", reason: "not_attempted", detail: "commitment hold" }],
  };
  const trace = { decision_after: { decision: "hold" }, mover: { kind: "commitment", scope: "steps_digest", index: null, receipt_id: null, outcome: null, status: null, reason: "steps_digest check failed" } };
  assert.equal(checkDeclaredPolicy("carry", trace, verdict), "no mismatch");
  assert.equal(checkDeclaredPolicy("hold", trace, verdict), "no mismatch");
});

test("declared policy: outside_scope entry for another receiver stays can't tell (skip only outside_scope)", () => {
  const verdict = {
    steps: [{ index: 1, outcome: "verified" }],
    notChecked: [{ scope: "steps_digest", reason: "outside_scope", detail: "another receiver's hold trace" }],
  };
  const trace = { decision_after: { decision: "hold" }, mover: { kind: "commitment", scope: "steps_digest", index: null, receipt_id: null, outcome: null, status: null, reason: "steps_digest check failed" } };
  // `outside_scope` is skipped, so no in-scope evidence for THIS receiver's own
  // rule remains; a receiver whose own rule does not hold on it cannot tell.
  assert.equal(checkDeclaredPolicy("carry", trace, verdict), "can't tell");
});

test("declared policy: no declaration is 'not declared', never inferred from behaviour", () => {
  assert.equal(checkDeclaredPolicy(null, zambaTrace, zambaVerdict), "not declared");
  assert.equal(checkDeclaredPolicy(undefined, zambaTrace, zambaVerdict), "not declared");
});

test("declared policy: hold with every step accepted and a proceed is no mismatch", () => {
  assert.equal(adctxTrace.decision_after.decision, "proceed");
  assert.equal(checkDeclaredPolicy("hold", adctxTrace, adctxVerdict), "no mismatch");
});

test("declared policy: hold with one step not accepted and a proceed is a mismatch", () => {
  // Synthetic pair in the shipped trace shape: decide() never emits proceed
  // with a not_checked step, so the trace is hand-built to exercise the branch.
  const verdict = { steps: [{ index: 1, outcome: "not_checked" }, { index: 2, outcome: "verified" }] };
  const trace = { decision_after: { decision: "proceed" }, mover: null };
  assert.equal(checkDeclaredPolicy("hold", trace, verdict), "mismatch");
});

test("declared policy: hold with an empty step list is 'can't tell', not a pass", () => {
  const trace = { decision_after: { decision: "proceed" }, mover: null };
  assert.equal(checkDeclaredPolicy("hold", trace, { steps: [] }), "can't tell");
  assert.throws(() => checkDeclaredPolicy("maybe", trace, { steps: [] }), /hold.*carry/);
});
