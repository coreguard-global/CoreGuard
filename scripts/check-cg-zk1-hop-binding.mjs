#!/usr/bin/env node
/**
 * check-cg-zk1-hop-binding — tiny presence + agreement checker for
 * fixtures/aer1/cg-zk1-hop-binding-draft-02.jsonc
 *
 * Presence AND agreement are separate. A runner with only the record can check
 * presence, not agreement; agreement is never inferred. The `reference` block is
 * outside the record and is never a second identity nor a wire artifact.
 *
 * DRAFT_FOR_DISCUSSION only. Not a proof backend, not conformance, not safe.
 * VERIFIED != SAFE; PASS != SAFE; proofBackend=NOT_BUILT; zkClaim=NONE;
 * proofVerdict=NOT_PROVEN; L4=RESEARCH / NOT CLAIMABLE.
 *
 * Every case's outcome is printed by the run itself, so a reviewer reads the
 * names off the wire (stdout) instead of off the fixture text. `--json` emits
 * the same outcomes as one machine-readable object.
 *
 * Usage:
 *   node scripts/check-cg-zk1-hop-binding.mjs [fixture]
 *   node scripts/check-cg-zk1-hop-binding.mjs [fixture] --record-only
 *   node scripts/check-cg-zk1-hop-binding.mjs [fixture] [--record-only] --json
 */
import { readFileSync } from "node:fs";

const argv = process.argv.slice(2);
const RECORD_ONLY = argv.includes("--record-only");
const JSON_OUT = argv.includes("--json");
const flagless = argv.filter((a) => !a.startsWith("--"));
const FIXTURE = flagless[0] ?? new URL("../fixtures/aer1/cg-zk1-hop-binding-draft-02.jsonc", import.meta.url);

const OUTCOMES = ["verified", "verification failed", "rejected: unresolvable record", "not checked", "absent"];
const HOP_FIELDS = ["prior_receipt_id", "prior_receiptCommitment", "canonical_input_digest"];
const REF_FIELDS = ["prior_receipt_id", "prior_receiptCommitment", "canonical_input_digest"];
const RECORD_CHECK = "proceeds independently";

// Minimal JSONC -> JSON: strip line/block comments + trailing commas (strings preserved).
function parseJsonc(text) {
  let out = "", inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1];
    if (inStr) { out += c; if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === "/" && n === "/") { while (i < text.length && text[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && n === "*") { i += 2; while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++; i++; continue; }
    out += c;
  }
  out = out.replace(/,(\s*[}\]])/g, "$1");
  return JSON.parse(out);
}

function present(v) { return typeof v === "string" && v.length > 0; }
function hopBindingCheck(record, reference) {
  const has = HOP_FIELDS.every((f) => present(record?.[f]));
  if (!has) return "absent"; // missing required field is absent, not divergent
  if (RECORD_ONLY || !reference) return "not checked"; // presence only; agreement not checked
  const agree = REF_FIELDS.every((f) => present(reference[f]) && record[f] === reference[f]);
  return agree ? "verified" : "verification failed";
}

function fail(msg) { console.error("CG-ZK1-HOP-BINDING: FAIL", msg); process.exit(1); }

let doc;
try { doc = parseJsonc(readFileSync(FIXTURE, "utf8")); }
catch (e) { fail(`cannot read/parse fixture: ${e.message}`); }

if (doc.fixture_set !== "cg-zk1-aer1-hop-binding-draft-02") fail(`fixture_set drift: ${doc.fixture_set}`);
if (doc.status !== "DRAFT_FOR_DISCUSSION") fail(`status must stay DRAFT_FOR_DISCUSSION, got ${doc.status}`);
if (JSON.stringify(doc.aer1_outcomes) !== JSON.stringify(OUTCOMES)) fail(`aer1_outcomes drift: ${JSON.stringify(doc.aer1_outcomes)}`);
if (!/VERIFIED != SAFE/.test(doc.claim_boundary ?? "") || !/proofBackend=NOT_BUILT/.test(doc.claim_boundary ?? "")) fail("claim boundary missing");

const cases = Array.isArray(doc.cases) ? doc.cases : [];
if (cases.length !== 2) fail(`expected 2 main cases, got ${cases.length}`);

const outcomes = [];

for (const c of cases) {
  const rec = c.record ?? {};
  const ref = c.reference ?? null;
  const exp = c.expected ?? {};
  // wire fields unprefixed; no presented_ prefix anywhere in the record
  for (const k of Object.keys(rec)) if (k.startsWith("presented_")) fail(`${c.case_id}: presented_ prefix in record (${k})`);
  if (!present(rec.receipt_id) || !present(rec.receiptCommitment)) fail(`${c.case_id}: receipt_id/receiptCommitment required`);
  // reference sits outside record, expected values only, not a second identity.
  // In normal mode a missing reference is a shape failure (agreement was asked
  // for and cannot run). In record-only mode a missing reference is the input
  // the mode exists for, so it is allowed; a supplied reference is still shape-
  // checked but deliberately ignored for agreement.
  const refSupplied = ref !== null && ref !== undefined;
  if (refSupplied) {
    if (typeof ref !== "object") fail(`${c.case_id}: reference block malformed`);
    if ("receipt_id" in ref || "receiptCommitment" in ref) fail(`${c.case_id}: reference must not carry receipt identity`);
    const refKeys = Object.keys(ref).sort();
    if (JSON.stringify(refKeys) !== JSON.stringify([...REF_FIELDS].sort())) fail(`${c.case_id}: reference keys drift ${JSON.stringify(refKeys)}`);
  } else if (!RECORD_ONLY) {
    fail(`${c.case_id}: reference block required outside record`);
  }

  const hop = hopBindingCheck(rec, ref);
  const recordCheck = RECORD_CHECK; // independent of hop verdict; local verdict not folded into record_check
  const envelopeFamilyCheck = "not checked";
  const annotation = "CG-ZK/1/example-family";

  // The readout is the run's own statement of each outcome; record-only mode
  // evaluates nothing about the record, so it says so instead of echoing the
  // normal-mode directive back as if it had been checked.
  outcomes.push({
    case_id: c.case_id,
    mode: RECORD_ONLY ? "record-only" : "normal",
    hop_binding_check: hop,
    record_check: RECORD_ONLY ? "not evaluated (record-only mode)" : recordCheck,
    envelope_family_check: envelopeFamilyCheck,
  });

  const want = RECORD_ONLY ? "not checked" : exp.hop_binding_check;
  if (hop !== want) fail(`${c.case_id}: hop_binding_check ${JSON.stringify(hop)} != expected ${JSON.stringify(want)}`);
  if (!RECORD_ONLY) {
    if (exp.record_check !== RECORD_CHECK) fail(`${c.case_id}: expected record_check must be ${JSON.stringify(RECORD_CHECK)}`);
    if (recordCheck !== exp.record_check) fail(`${c.case_id}: record_check ${recordCheck} != ${exp.record_check}`);
    if (exp.envelope_family_check !== envelopeFamilyCheck) fail(`${c.case_id}: envelope_family_check drift`);
    if (exp.envelope_family_annotation !== annotation) fail(`${c.case_id}: envelope_family_annotation drift`);
    if (!OUTCOMES.includes(exp.hop_binding_check)) fail(`${c.case_id}: unknown outcome ${exp.hop_binding_check}`);
  }
}

// note-only cases must stay note-only
for (const n of (doc.fixture_notes ?? [])) if (n.status && !String(n.status).includes("NOTE_ONLY")) fail(`note ${n.case_id} not note-only`);

if (JSON_OUT) {
  console.log(JSON.stringify({ fixture_set: doc.fixture_set, status: doc.status, mode: RECORD_ONLY ? "record-only" : "normal", outcomes }, null, 2));
} else {
  for (const o of outcomes) {
    console.log(`CASE ${o.case_id} [${o.mode}]: hop_binding_check=${o.hop_binding_check}; record_check=${o.record_check}; envelope_family_check=${o.envelope_family_check}`);
  }
}

console.log("CG-ZK1-HOP-BINDING: OK",
  RECORD_ONLY ? "(record-only: presence checked, agreement not checked)" : "(presence + agreement checked; record_check unified)",
  "DRAFT_FOR_DISCUSSION; VERIFIED != SAFE; proofBackend=NOT_BUILT; proofVerdict=NOT_PROVEN");
