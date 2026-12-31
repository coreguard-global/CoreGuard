// Negative tests for the CoreGuard decision -> AER-1 approval-binding bridge.
// All decision records and results here are synthetic fixtures. No record is a
// production receipt, approval, or payment. The bridge demonstrates a mechanism
// only; it does not prove production enforcement.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  DecisionBridgeError,
  buildDecisionBoundChain,
  canonicalJson,
  digest,
  verifyDecisionBinding,
} from "../../examples/aer1-approval-binding/chain.mjs";

const ROOT = process.cwd();
const DECISION_PATH = join(ROOT, "examples", "aer1-decision-binding", "decision.json");
const RESULT = { symbol: "BTC", price_usd: "48229.65", currency: "USD" };

function committedDecision() {
  const bytes = readFileSync(DECISION_PATH);
  return { bytes, decision: JSON.parse(bytes.toString("utf8")) };
}

function withVerdict(verdict) {
  const { decision } = committedDecision();
  const changed = { ...decision, verdict };
  return {
    bytes: Buffer.from(canonicalJson(changed), "utf8"),
    decision: changed,
  };
}

test("bridge negative: a synthetic hold decision cannot build an AER-1 offer", () => {
  // Synthetic hold fixture. The emitter accepts allow or hold; the bridge is
  // stricter and builds an offer only from an allow decision.
  const hold = withVerdict("hold");
  assert.throws(
    () => buildDecisionBoundChain({ decisionBytes: hold.bytes, decision: hold.decision, result: RESULT }),
    (error) => error instanceof DecisionBridgeError &&
      error.code === "DECISION_NOT_ALLOW" &&
      /synthetic fixture policy/.test(error.message),
  );
});

test("bridge negative: a synthetic deny decision cannot build an AER-1 offer", () => {
  // Synthetic out-of-schema fixture. The CoreGuard emitter does not emit deny
  // for this record; this deny value exists only to exercise the bridge guard.
  // It is not a production denial or a claim about emitter behavior.
  const deny = withVerdict("deny");
  assert.throws(
    () => buildDecisionBoundChain({ decisionBytes: deny.bytes, decision: deny.decision, result: RESULT }),
    (error) => error instanceof DecisionBridgeError &&
      error.code === "DECISION_NOT_ALLOW" &&
      /synthetic fixture policy/.test(error.message),
  );
});

test("bridge negative: changing the decision bytes after signing breaks the offer citation", () => {
  const original = committedDecision();
  const bound = buildDecisionBoundChain({
    decisionBytes: original.bytes,
    decision: original.decision,
    result: RESULT,
  });
  const good = verifyDecisionBinding({
    decisionBytes: original.bytes,
    decision: original.decision,
    offer: bound.offer,
  });
  assert.equal(good.ok, true, JSON.stringify(good.checks));

  // Change the decision after the offer was built. The id stays the same, but
  // the hash of the bytes the offer cites no longer recomputes to the decision.
  const tamperedDecision = {
    ...original.decision,
    tool_call: { name: "live_price", arguments: { symbol: "ETH" } },
  };
  const tamperedBytes = Buffer.from(canonicalJson(tamperedDecision), "utf8");
  assert.notEqual(digest(tamperedBytes), digest(original.bytes));

  const bad = verifyDecisionBinding({
    decisionBytes: tamperedBytes,
    decision: tamperedDecision,
    offer: bound.offer,
  });
  assert.equal(bad.ok, false);
  const citation = bad.checks.find((c) => c.name === "offer cites the CoreGuard decision by id and output_hash");
  assert.equal(citation.ok, false);
  // The changed tool call also no longer matches the offered tool call.
  const coverage = bad.checks.find((c) => c.name === "decision allows the offered tool call");
  assert.equal(coverage.ok, false);
});
