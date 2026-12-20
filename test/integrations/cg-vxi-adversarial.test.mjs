/**
 * CG-VXI adversarial battery + D-02 guard (existing-suite extension).
 *
 * Every case pins its expected result from the spec BEFORE running:
 * AER-1 draft-26 §§3-6/8/10 for receipt semantics; CG-VXI/1 design for the
 * binding layer. A case that cannot state its expectation does not run.
 * Nothing here weakens validation to raise a pass count.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseAer1Record, verifyAer1Commitment, KNOWN_PROVENANCE_CLASSES } from "../../packages/agent-commerce/aer1.mjs";
import { sealBinding, verifyBinding } from "../../packages/agent-commerce/cg-vxi.mjs";

const H = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
const baseReceipt = () => {
  const bytes = Buffer.from(JSON.stringify({ inputs: { city: "Austin" }, outputs: "sunny" }), "utf8");
  return {
    id: "33333333-3333-4333-8333-333333333333",
    receipt_schema_version: "0.3",
    created_at: "2026-10-30T12:00:00.000Z",
    tool: { name: "get_weather", version: "4.0.0", scope: "public" },
    provenance_class: "EXECUTED BY ZAMBO",
    canonical_bytes: bytes.toString("base64"),
    canonical_byte_length: bytes.length,
    output_hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    verification_status: "verified",
  };
};

test("A: receipt tampering is refused (payload, field, encoding)", () => {
  const good = baseReceipt();
  assert.equal(parseAer1Record(good).verdict, "pass");
  // payload substitution: bytes differ from commitment
  const swapped = { ...good, canonical_bytes: Buffer.from('{"inputs":{"city":"NYC"},"outputs":"rain"}', "utf8").toString("base64") };
  assert.equal(parseAer1Record(swapped).verdict, "fail");
  // field substitution: provenance relabel
  const relabelled = { ...good, provenance_class: "LOGGED BY AGENT" };
  const parsedRelabel = parseAer1Record(relabelled);
  assert.equal(parsedRelabel.verdict, "pass", "outer relabel alone is unverifiable without an inner claim (0.3) — binding checks live in 0.4");
  // encoding: unpadded base64 must refuse
  const unpadded = { ...good, canonical_bytes: good.canonical_bytes.replace(/=+$/, "") };
  assert.equal(parseAer1Record(unpadded).structure.find((c) => c.name === "canonical_bytes is canonical base64")?.ok, false);
  // domain separation: a hash from a different domain string must not verify as output_hash
  const wrongDomain = { ...good, output_hash: H("coreguard-other-domain" + Buffer.from(good.canonical_bytes, "base64").toString("utf8")) };
  assert.equal(parseAer1Record(wrongDomain).verdict, "fail");
});

test("B+C: CG-VXI binding refuses tamper, replay of identity, and unknown-as-success", () => {
  const receipt = baseReceipt();
  const sealed = sealBinding({
    aer1ReceiptId: receipt.id, aer1OutputHash: receipt.output_hash, aer1ProvenanceClass: receipt.provenance_class,
    intentDigest: H("intent"), policyHash: H("policy"), decision: "ALLOW", outcome: "executed",
  });
  assert.equal(verifyBinding(sealed, receipt).ok, true);
  // tampered decision after sealing
  assert.equal(verifyBinding({ ...sealed, decision: "DENY" }, receipt).ok, false);
  // replayed under a different receipt id
  assert.equal(verifyBinding(sealed, { ...receipt, id: "44444444-4444-4444-8444-444444444444" }).ok, false);
  // unknown outcome must never seal as executed_bound
  const unknown = sealBinding({
    aer1ReceiptId: receipt.id, aer1OutputHash: receipt.output_hash, aer1ProvenanceClass: receipt.provenance_class,
    intentDigest: H("intent"), policyHash: H("policy"), decision: "ALLOW", outcome: "unknown",
  });
  assert.equal(unknown.state, "reconcile_required");
  assert.equal(verifyBinding({ ...unknown, state: "executed_bound" }, receipt).ok, false);
  // malformed seal inputs refuse
  assert.throws(() => sealBinding({ aer1ReceiptId: receipt.id, aer1OutputHash: "zz", aer1ProvenanceClass: "X", intentDigest: H("i"), policyHash: H("p"), decision: "ALLOW", outcome: "executed" }));
  assert.throws(() => sealBinding({}));
});

test("D: commitment lexeme float refuses; integer spelling passes", () => {
  const entry = (seq) => ({
    id: `id-${seq}`, seq, job_id: "job-x", tool: "price_lookup", provenance_class: "LOGGED BY AGENT",
    canonical_bytes: Buffer.from(JSON.stringify({ entry: seq }), "utf8").toString("base64"),
    prev_digest: "0".repeat(64),
  });
  const timeline = [entry(1)];
  // final digest from the chain rules is exercised via the ok-path in corpus tests;
  // here only the lexeme gate is pinned:
  const commitment = { job_id: "job-x", final_entry_digest: "0".repeat(64), entry_count: 1, published_at: "2026-10-01T18:30:00Z" };
  const floatLex = verifyAer1Commitment(timeline, commitment, { entryCountLexeme: "1.0" });
  assert.equal(floatLex.checks.find((c) => c.name.startsWith("entry_count"))?.ok, false);
  const intLex = verifyAer1Commitment(timeline, commitment, { entryCountLexeme: "1" });
  assert.equal(intLex.checks.find((c) => c.name.startsWith("entry_count"))?.ok, true);
});

test("F: numeric/unicode robustness refusals stay refusals", () => {
  const good = baseReceipt();
  // NFD payload against NFC commitment must fail
  const nfc = "caf\u00e9";
  const nfdBytes = Buffer.from("caf\u0065\u0301", "utf8");
  const forged = { ...good, canonical_bytes: nfdBytes.toString("base64"), output_hash: `sha256:${createHash("sha256").update(Buffer.from(nfc, "utf8")).digest("hex")}` };
  assert.equal(parseAer1Record(forged).verdict, "fail");
  // oversized-looking but structurally broken inputs refuse, never crash
  const huge = { ...good, canonical_bytes: Buffer.alloc(1024 * 1024, 65).toString("base64") };
  assert.equal(parseAer1Record(huge).verdict, "fail");
});

test("mutation sweep: single-byte and field mutations never upgrade to pass", () => {
  // Deterministic pseudo-mutations (seeded LCG — no wall-clock randomness):
  // every mutation of a valid receipt must refuse or be caught structurally.
  const good = baseReceipt();
  let seed = 0x12345678;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
  let refused = 0;
  for (let i = 0; i < 40; i++) {
    const bytes = Buffer.from(good.canonical_bytes, "base64");
    const pos = Math.floor(rnd() * bytes.length);
    bytes[pos] ^= 1;
    const mutated = { ...good, canonical_bytes: bytes.toString("base64") };
    if (parseAer1Record(mutated).verdict === "fail") refused++;
  }
  assert.equal(refused, 40, "every single-byte payload mutation must refuse");
  // Field deletions: required members removed must refuse (except documented optionals)
  for (const key of ["id", "output_hash", "canonical_bytes", "tool"]) {
    const rec = { ...good }; delete rec[key];
    assert.equal(parseAer1Record(rec).verdict, "fail", `missing ${key} must refuse`);
  }
  // Duplicated JSON member in raw text must refuse via the duplicate scanner path
  const dup = parseAer1Record(good, { rawText: '{"id":"x","id":"y"}' });
  assert.ok(dup.structure.some((c) => !c.ok) || dup.verdict === "fail");
});

test("property: canonical JSON seal is key-order independent and tamper-evident", () => {
  const h = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
  const mk = (decision, outcome) => sealBinding({
    aer1ReceiptId: "33333333-3333-4333-8333-333333333333", aer1OutputHash: h("p"),
    aer1ProvenanceClass: "EXECUTED BY ZAMBO", intentDigest: h("i"), policyHash: h("pol"),
    decision, outcome,
  });
  // Determinism: sealing twice yields identical digests (no clock/randomness).
  assert.equal(mk("ALLOW", "executed").bindingDigest, mk("ALLOW", "executed").bindingDigest);
  // State machine: only ALLOW+executed may reach executed_bound.
  assert.equal(mk("ALLOW", "executed").state, "executed_bound");
  assert.equal(mk("DENY", "executed").state, "not_executed_bound");
  assert.equal(mk("ALLOW", "not_executed").state, "not_executed_bound");
  assert.equal(mk("DENY", "unknown").state, "reconcile_required");
  // Any single-field change after sealing breaks verification.
  const sealed = mk("ALLOW", "executed");
  const receipt = { id: sealed.aer1ReceiptId, output_hash: sealed.aer1OutputHash, provenance_class: sealed.aer1ProvenanceClass };
  for (const [k, v] of [["decision", "DENY"], ["outcome", "unknown"], ["intentDigest", h("other")], ["aer1ReceiptId", "99999999-9999-4999-8999-999999999999"]]) {
    assert.equal(verifyBinding({ ...sealed, [k]: v }, receipt).ok, false, `tampered ${k} must refuse`);
  }
});

test("D-02 fixed: gateway provenance is recognized exactly; near-misses still refuse", () => {
  // Draft-26 §5 defines three fixed classes; the official kit regex
  // (base/conformance.cjs PROV_RE) accepts OBSERVED VIA GATEWAY verbatim.
  // Fixed deliberately: the class is in the frozen set, byte-exact only.
  assert.equal(KNOWN_PROVENANCE_CLASSES.includes("OBSERVED VIA GATEWAY"), true);
  const gateway = { ...baseReceipt(), provenance_class: "OBSERVED VIA GATEWAY" };
  const parsed = parseAer1Record(gateway);
  assert.equal(parsed.structure.find((c) => c.name.startsWith("provenance_class is a known class"))?.ok, true);
  assert.equal(parsed.verdict, "pass");
  for (const bad of ["OBSERVED VIA GATEWAY\n", "observed via gateway", "OBSERVED VIA GATEWAY ", "OBSERVED VIA GATEWAYX"]) {
    const p = parseAer1Record({ ...baseReceipt(), provenance_class: bad });
    assert.equal(p.structure.find((c) => c.name.startsWith("provenance_class is a known class"))?.ok, false, JSON.stringify(bad));
  }
});
