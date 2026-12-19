import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  NACHWEIS_PROFILE, NACHWEIS_SPEC, NACHWEIS_BOUNDARY,
  recordHash, intentHash, resolveNachweisExport,
} from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";

const INTENT = {
  items: [{ name: "Widget", quantity: 1, unitAmount: 1299, currency: "USD" }],
  fees: { shipping: 0, tax: 0 },
  amount: 1299,
  total: 1299,
  currency: "USD",
  rail: "card",
  payee: { value: "store.example.com" },
  recipient: { identity: "store.example.com" },
};

function makeExport(overrides = {}) {
  const ih = intentHash(INTENT);
  const pay = {
    id: "pay_1", kind: "pay", prevHash: null, intent: INTENT, intentHash: ih,
    decision: "allow", reasons: ["OK"], createdAt: "2026-11-26T10:00:00.000Z",
  };
  pay.hash = recordHash(pay);
  const execution = {
    id: "ex_1", kind: "execution", prevHash: pay.hash, refId: "pay_1",
    intentHash: ih, decision: null, reasons: null, createdAt: "2026-11-26T10:00:01.000Z",
    amount: 1299, currency: "USD", rail: "card", payee: { value: "store.example.com" },
    railStatus: "succeeded", railRef: "tr_demo",
    ...overrides,
  };
  execution.hash = recordHash(execution);
  return { format: NACHWEIS_PROFILE, records: [pay, execution], execution };
}

test("profile constants and boundary are explicit", () => {
  assert.equal(NACHWEIS_PROFILE, "nachweis/v1");
  assert.equal(NACHWEIS_SPEC, "CG-PROFILE-NACHWEIS/2");
  assert.match(NACHWEIS_BOUNDARY, /no signature/);
  assert.match(NACHWEIS_BOUNDARY, /VERIFIED != SAFE/);
});

test("a well-formed export resolves by recomputed id and links to its decision", () => {
  const { records, execution } = makeExport();
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, true, JSON.stringify(res.codes));
  assert.deepEqual(res.codes, []);
  assert.equal(res.checks.receiptId, "MATCH");
  assert.equal(res.checks.intent, "MATCH");
  assert.deepEqual(res.checks.drift, []);
  assert.equal(res.decision.decision, "allow");
  assert.deepEqual(res.decision.reasons, ["OK"]);
});

test("an unknown id is RECORD_NOT_FOUND, never a pass", () => {
  const { records } = makeExport();
  const res = resolveNachweisExport({ records }, "0".repeat(64));
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["RECORD_NOT_FOUND"]);
});

test("a malformed receipt_id is refused before any lookup", () => {
  const { records } = makeExport();
  const res = resolveNachweisExport({ records }, "3cbb6b2c");
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["INVALID_RECEIPT_ID"]);
});

test("editing the amount after the id was computed fails both the hash and the drift check", () => {
  const { records, execution } = makeExport();
  const tampered = { ...execution, amount: 12000 };
  const res = resolveNachweisExport({ records: [records[0], tampered] }, execution.hash);
  assert.equal(res.ok, false);
  assert.ok(res.codes.includes("HASH_MISMATCH"), JSON.stringify(res.codes));
  assert.ok(res.codes.includes("AMOUNT_DRIFT"), JSON.stringify(res.codes));
});

test("a payee swap is named, not smoothed over", () => {
  const { records, execution } = makeExport();
  const tampered = { ...execution, payee: { value: "attacker.example" } };
  tampered.hash = recordHash(tampered);
  const res = resolveNachweisExport({ records: [records[0], tampered] }, tampered.hash);
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["PAYEE_DRIFT"]);
});

test("a mismatched intentHash stops the field comparison instead of guessing", () => {
  const { records, execution } = makeExport({ intentHash: "sha256:" + "ab".repeat(32) });
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, false);
  assert.ok(res.codes.includes("INTENT_HASH_MISMATCH"));
  assert.deepEqual(res.checks.drift, []);
});

test("a dangling refId is REF_MISSING", () => {
  const { records, execution } = makeExport({ refId: "pay_missing" });
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, false);
  assert.ok(res.codes.includes("REF_MISSING"));
});

test("an id that names a non-execution record is UNEXPECTED_KIND", () => {
  const { records } = makeExport();
  const pay = records[0];
  const res = resolveNachweisExport({ records }, pay.hash);
  assert.equal(res.ok, false);
  assert.ok(res.codes.includes("UNEXPECTED_KIND"));
});

test("the resolver is pure: same input, same output, no files or network", () => {
  const { records, execution } = makeExport();
  const a = resolveNachweisExport({ records }, execution.hash);
  const b = resolveNachweisExport(JSON.parse(JSON.stringify({ records })), execution.hash);
  assert.equal(a.checks.receiptId, b.checks.receiptId);
  assert.equal(a.record.hash, b.record.hash);
});

// Pinned against the upstream public demo fixture. The file is a reduction of
// prokura-network/prokura-verify fixtures/nachweis-demo-allow.json (Apache-2.0)
// to the fields the record hash covers; values are unchanged. If this test
// fails, either the hashing layout changed or the fixture was edited.
const PINNED_DEMO = JSON.parse(
  readFileSync(new URL("../fixtures/nachweis/demo-allow-reduced.json", import.meta.url), "utf8"),
);

const PINNED_IDS = [
  "d7aa1c8e3720bae0071e505da1bdfa31e0a6582035775b96d27e2fa8d9785824",
  "5ae6174ee39ae4724a54554d8986bd4de88ccb32a1c637441ce539be9d0769b6",
  "3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b",
  "d87faf507d9b4ad80c4631b060239edd1fb3420e44fb9dcd6724b079627a1be8",
  "d57c5f03fdc4f23776b20103ea3bf6e08d3c559283ecc745a5aa20c9f002af32",
  "84fb5a48e1716316ffdfb771e696cd45279afa5e68a0dad0c619965031ca921f",
  "1898f13c068b66ed5111da30f5913f14cea37e85e5955adfbc00f293d9f23d90",
];

// Pinned copies of the two #17 edge fixtures from prokura-network/prokura-verify
// fixtures/profiles/ at current main (Apache-2.0). Bytes are identical to
// upstream so a reviewer can diff them; if either hash moves, the fixture was
// edited here and the test should say so by name.
const UPSTREAM_EDGE_FIXTURES = [
  {
    file: "prokura-execution-intent-null.json",
    sha256: "63a27431a9d994813e03156674732acc63369d1ddd020d95aa8052595f92369f",
    expect: { ok: true, codes: [] },
  },
  {
    file: "prokura-ref-not-decision.json",
    sha256: "45745857273961d376e243eec39b9703039a4bc0d258e305efe490c9985d35f0",
    expect: { ok: false, codes: ["UNEXPECTED_REF_KIND"] },
  },
];

test("the pinned #17 edge fixtures keep their upstream bytes and resolve to their expected rows", () => {
  for (const { file, sha256, expect } of UPSTREAM_EDGE_FIXTURES) {
    const bytes = readFileSync(new URL(`../fixtures/nachweis/${file}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, `${file}: pinned bytes moved`);
    const fixture = JSON.parse(bytes.toString("utf8"));
    assert.equal(fixture.profile, "nachweis/v1");
    assert.deepEqual(fixture.expect, expect, `${file}: fixture expect`);
    const res = resolveNachweisExport(fixture.export, fixture.receipt_id);
    assert.equal(res.ok, expect.ok, `${file}: ${JSON.stringify(res.codes)}`);
    assert.deepEqual(res.codes, expect.codes, file);
  }
});

test("the pinned demo fixture reproduces all seven record ids", () => {
  assert.equal(PINNED_DEMO.license, "Apache-2.0");
  assert.equal(PINNED_DEMO.source, "prokura-network/prokura-verify");
  assert.equal(PINNED_DEMO.records.length, 7);
  assert.deepEqual(PINNED_DEMO.records.map((r) => recordHash(r)), PINNED_IDS);
  assert.deepEqual(PINNED_DEMO.records.map((r) => r.hash), PINNED_IDS);
});

test("the pinned demo receipt resolves to the allow decision it follows", () => {
  const res = resolveNachweisExport(PINNED_DEMO, "3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b");
  assert.equal(res.ok, true, JSON.stringify(res.codes));
  assert.deepEqual(res.codes, []);
  assert.equal(res.checks.receiptId, "MATCH");
  assert.equal(res.checks.intent, "MATCH");
  assert.deepEqual(res.checks.drift, []);
  assert.equal(res.decision.decision, "allow");
  assert.deepEqual(res.decision.reasons, ["OK"]);
  assert.equal(res.decision.kind, "pay");
  assert.equal(res.decision.hash, "MATCH");
});

// §8 (prokura-network/prokura-verify docs/nachweis-format.md as finalized): every
// code in §8.5 has a case here, each proven to bite, not assumed.
test("§8.1: a duplicate hash is AMBIGUOUS_RECORD and a duplicate ref target is AMBIGUOUS_REF", () => {
  const first = makeExport();
  first.records.push(structuredClone(first.execution));
  assert.deepEqual(resolveNachweisExport({ records: first.records }, first.execution.hash).codes, ["AMBIGUOUS_RECORD"]);

  const second = makeExport();
  second.records.push(structuredClone(second.records[0]));
  assert.deepEqual(resolveNachweisExport({ records: second.records }, second.execution.hash).codes, ["AMBIGUOUS_REF"]);
});

test("§8.2: a decision edited in place is REF_HASH_MISMATCH, not a pass", () => {
  const { records, execution } = makeExport();
  records[0].decision = "deny";
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["REF_HASH_MISMATCH"]);
  assert.equal(res.decision.hash, "MISMATCH");
  assert.deepEqual(res.reached.map((r) => r.hash), ["MISMATCH"]);
});

test("§8.2: every further refId is walked and recomputed; one outside the export is EXTERNAL, not a failure", () => {
  const { records, execution } = makeExport();
  const pay = records[0];
  const check = {
    id: "check_1", kind: "check", prevHash: null, refId: null, intent: INTENT, intentHash: intentHash(INTENT),
    decision: "allow", reasons: ["OK"], createdAt: "2026-11-26T09:59:59.000Z",
  };
  check.hash = recordHash(check);
  pay.refId = check.id;
  pay.hash = recordHash(pay);
  execution.prevHash = pay.hash;
  execution.hash = recordHash(execution);
  records.unshift(check);

  let res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, true, JSON.stringify(res.codes));
  assert.deepEqual(res.reached.map((r) => [r.id, r.hash]), [["pay_1", "MATCH"], ["check_1", "MATCH"]]);

  check.reasons = ["EDITED"];
  res = resolveNachweisExport({ records }, execution.hash);
  assert.deepEqual(res.codes, ["REF_HASH_MISMATCH"]);

  check.reasons = ["OK"];
  pay.refId = "check_outside_export";
  pay.hash = recordHash(pay);
  execution.prevHash = pay.hash;
  execution.hash = recordHash(execution);
  res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, true, JSON.stringify(res.codes));
  assert.deepEqual(res.reached.at(-1), { id: "check_outside_export", kind: null, hash: "EXTERNAL" });
});

test("§8.2: a refId loop is REF_CYCLE", () => {
  const { records, execution } = makeExport();
  records[0].refId = execution.id;
  records[0].hash = recordHash(records[0]);
  execution.prevHash = records[0].hash;
  execution.hash = recordHash(execution);
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, false);
  assert.ok(res.codes.includes("REF_CYCLE"), JSON.stringify(res.codes));
});

test("§8.3: the intent hash is derived from decision.intent, not compared as two stored strings", () => {
  const { records, execution } = makeExport();
  const pay = records[0];
  pay.intent = { ...pay.intent, amount: 999 };
  pay.hash = recordHash(pay); // stored intentHash left untouched on both records
  execution.prevHash = pay.hash;
  execution.hash = recordHash(execution);
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.intent, "MISMATCH");
  assert.ok(res.codes.includes("INTENT_HASH_MISMATCH"), JSON.stringify(res.codes));
  assert.deepEqual(res.drift, []); // drift is not judged against an intent that did not match
});

test("§8.3: a decision without an intent object is INTENT_MISSING", () => {
  const { records, execution } = makeExport();
  const pay = records[0];
  pay.intent = null;
  pay.hash = recordHash(pay);
  execution.prevHash = pay.hash;
  execution.hash = recordHash(execution);
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["INTENT_MISSING"]);
  assert.equal(res.intent, "MISMATCH");
});

test("§8.3: a null own intent is §2 absence, not a mismatch; a carried intent object is derived", () => {
  const absent = makeExport({ intent: null });
  const res = resolveNachweisExport({ records: absent.records }, absent.execution.hash);
  assert.equal(res.ok, true, JSON.stringify(res.codes));
  assert.equal(res.intent, "MATCH");

  const carried = makeExport({ intent: { ...INTENT, amount: 1 } });
  const bad = resolveNachweisExport({ records: carried.records }, carried.execution.hash);
  assert.ok(bad.codes.includes("INTENT_HASH_MISMATCH"), JSON.stringify(bad.codes));

  // present but neither an object nor null is not an absence form
  for (const own of ["intent", [], 7, true]) {
    const weird = makeExport({ intent: own });
    const r = resolveNachweisExport({ records: weird.records }, weird.execution.hash);
    assert.ok(r.codes.includes("INTENT_HASH_MISMATCH"), `${JSON.stringify(own)}: ${JSON.stringify(r.codes)}`);
  }
});

test("§8.2: a refId that names a non-decision record is UNEXPECTED_REF_KIND", () => {
  const { records, execution } = makeExport();
  const copy = {
    ...records[0], id: "ex_copy", kind: "execution", decision: null, reasons: null,
  };
  copy.hash = recordHash(copy);
  const ex = { ...execution, refId: "ex_copy" };
  ex.hash = recordHash(ex);

  let res = resolveNachweisExport({ records: [records[0], copy, ex] }, ex.hash);
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["UNEXPECTED_REF_KIND"]);
  assert.equal(res.decision.kind, "execution");
  assert.deepEqual(res.reached.map((r) => [r.id, r.hash]), [["ex_copy", "MATCH"]]);

  // UNEXPECTED_REF_KIND comes after walk codes and before REF_HASH_MISMATCH
  copy.reasons = ["EDITED"];
  res = resolveNachweisExport({ records: [records[0], copy, ex] }, ex.hash);
  assert.deepEqual(res.codes, ["UNEXPECTED_REF_KIND", "REF_HASH_MISMATCH"]);

  // an event kind (approval) and a record with no kind are both non-decisions
  for (const [label, kind] of [["approval", "approval"], ["no kind", undefined]]) {
    const event = { ...records[0], id: "ev_1", kind, decision: "allow", reasons: ["OK"] };
    if (kind === undefined) delete event.kind;
    event.hash = recordHash(event);
    const ex2 = { ...execution, refId: "ev_1" };
    ex2.hash = recordHash(ex2);
    const got = resolveNachweisExport({ records: [records[0], event, ex2] }, ex2.hash);
    assert.ok(got.codes.includes("UNEXPECTED_REF_KIND"), `${label}: ${JSON.stringify(got.codes)}`);
  }

  // only the record the execution's refId names is checked for kind; later hops are not
  const later = { ...records[0], id: "ex_copy_2", kind: "execution", decision: null, reasons: null, refId: "pay_later" };
  later.hash = recordHash(later);
  const payLater = { ...records[0], id: "pay_later", decision: "allow" };
  payLater.hash = recordHash(payLater);
  const ex3 = { ...execution, refId: "pay_later" };
  ex3.hash = recordHash(ex3);
  const ok = resolveNachweisExport({ records: [records[0], payLater, later, ex3] }, ex3.hash);
  assert.deepEqual(ok.codes, []);
});

test("§8.4: all four drift fields are named in the fixed order, and the layer can be switched off", () => {
  const { records, execution } = makeExport({
    amount: 1, currency: "EUR", rail: "x402", payee: { value: "evil.example" },
  });
  const res = resolveNachweisExport({ records }, execution.hash);
  assert.deepEqual(res.codes, ["AMOUNT_DRIFT", "CURRENCY_DRIFT", "RAIL_DRIFT", "PAYEE_DRIFT"]);
  assert.deepEqual(res.drift, ["amount", "currency", "rail", "payee"]);

  const off = resolveNachweisExport({ records }, execution.hash, { drift: false });
  assert.equal(off.ok, true);
  assert.deepEqual(off.codes, []);
  assert.equal(off.drift, "NOT_CHECKED");
});

test("§8.1: a receipt_id with a trailing newline is INVALID_RECEIPT_ID", () => {
  const { records } = makeExport();
  const res = resolveNachweisExport({ records }, "a".repeat(64) + "\n");
  assert.equal(res.ok, false);
  assert.deepEqual(res.codes, ["INVALID_RECEIPT_ID"]);
});

test("§3.2: a present §2.4 optional field is part of the record hash, including when null", () => {
  const { records } = makeExport();
  const base = recordHash(records[0]);
  const withStatus = { ...records[0], statusAtSubmission: null };
  assert.notEqual(recordHash(withStatus), base);
  const withRead = { ...records[0], statusAtSubmission: { readAt: "2026-11-26T10:00:00.000Z", revocationSeq: 0 } };
  assert.notEqual(recordHash(withRead), recordHash(withStatus));
  const { statusAtSubmission: _drop, ...withoutField } = withRead;
  assert.equal(recordHash(withoutField), base);
});
