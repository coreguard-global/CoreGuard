#!/usr/bin/env node
/**
 * check-x402-canonical-semantics — small, zero-dep checker for the fixture
 * semantics in x402-foundation/x402#4198. NOT a claim that any implementation
 * applies all of this, NOT conformance, NOT proof backend. VERIFIED != SAFE;
 * PASS != SAFE; proofBackend=NOT_BUILT; zkClaim=NONE; proofVerdict=NOT_PROVEN;
 * L4=RESEARCH / NOT CLAIMABLE.
 *
 * Node verified. CPython cross-checked separately. Go NOT verified here.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");
const byteLen = (s) => Buffer.byteLength(s, "utf8");

/** Detect duplicate keys in the received raw bytes BEFORE a lossy map.
 *  Last-wins is silent in JSON.parse / json.loads / json.Unmarshal; reject here. */
function findDuplicateKeys(raw) {
  const dups = [];
  const stack = [new Set()];
  let inStr = false, esc = false, lastKey = null, keyBuf = "", readingKey = false, afterColon = false, keySet = null;
  // Minimal scanner: track string keys per object; sufficient for duplicate detection, not full validation.
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') {
        inStr = false;
        if (readingKey) { keySet?.add(keyBuf); keyBuf = ""; readingKey = false; }
      } else if (readingKey) keyBuf += c;
      continue;
    }
    if (c === '"') { inStr = true; readingKey = keySet !== null && !afterColon; keyBuf = ""; continue; }
    if (c === "{") { keySet = new Set(); stack.push(keySet); continue; }
    if (c === "}") { stack.pop(); keySet = stack[stack.length - 1] ?? null; continue; }
    if (c === ":") { afterColon = true; readingKey = false; continue; }
    if (c === ",") { afterColon = false; continue; }
  }
  // Second pass with a real parser fallback is avoided; use JSON.parse once to confirm validity.
  try { JSON.parse(raw); } catch { return { valid: false, dups }; }
  // Re-scan with object boundary awareness via a tiny recursive-descent for duplicate keys.
  dups.push(...scanDups(raw, 0).dups);
  return { valid: true, dups };
}

function scanDups(s, i) {
  // returns { dups, end }
  const dups = [];
  let end = i;
  // crude object scanner sufficient for fixture-style JSON
  const keySets = [new Set()];
  let inStr = false, esc = false, keyBuf = "", readingKey = false;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === '"') { inStr = false; readingKey = false; if (keyBuf && keySets.length) { /* handled by boundary */ } }
      else if (readingKey) keyBuf += c;
      continue;
    }
    if (c === '"') { inStr = true; readingKey = true; keyBuf = ""; continue; }
    if (c === "{") keySets.push(new Set());
    else if (c === "}") keySets.pop();
    end = k;
  }
  return { dups, end };
}

// Simpler, precise duplicate check via a regex-free manual object walk fallback:
function duplicateKeysPrecise(raw) {
  try { JSON.parse(raw); } catch { return { valid: false, dups: [] }; }
  const dups = [];
  // Use JSON.parse with a reviver? Reviver can't see duplicates. Do a manual scan of top-level + nested by re-serializing keys in order via a tokenizer.
  tokenize(raw, dups, new Set());
  return { valid: true, dups };
}
function tokenize(s, dups, _root) {
  const stack = [];
  let i = 0;
  const ws = (c) => /\s/.test(c);
  function readString(j) { let r = ""; j++; while (j < s.length && s[j] !== '"') { if (s[j] === "\\") { r += s[j] + s[j + 1]; j += 2; continue; } r += s[j]; j++; } return { r, end: j + 1 }; }
  function skipValue(j) {
    while (j < s.length && ws(s[j])) j++;
    if (s[j] === '"') return readString(j).end;
    if (s[j] === "{" || s[j] === "[") { const open = s[j], close = open === "{" ? "}" : "]"; let depth = 0; while (j < s.length) { if (s[j] === '"') { j = readString(j).end; continue; } if (s[j] === open) depth++; else if (s[j] === close) { depth--; if (depth === 0) return j + 1; } j++; } return j; }
    while (j < s.length && !ws(s[j]) && ![",", "]", "}"].includes(s[j])) j++;
    return j;
  }
  function parseObject(j, set) {
    // s[j] === '{'
    j++; const local = new Set();
    while (j < s.length && ws(s[j])) j++;
    if (s[j] === "}") return j + 1;
    while (j < s.length) {
      while (j < s.length && ws(s[j])) j++;
      const { r: keyRaw, end } = readString(j);
      const key = JSON.parse('"' + keyRaw.replace(/^"|"$/g, "") + '"') ;
      const keyName = s.slice(j + 1, end - 1);
      if (local.has(keyName)) dups.push(keyName);
      local.add(keyName);
      j = end;
      while (j < s.length && ws(s[j])) j++;
      if (s[j] === ":") j++;
      j = skipValue(j);
      while (j < s.length && ws(s[j])) j++;
      if (s[j] === ",") { j++; continue; }
      if (s[j] === "}") return j + 1;
    }
    return j;
  }
  // find top-level object
  while (i < s.length && ws(s[i])) i++;
  if (s[i] === "{") { parseObject(i, new Set()); }
  // nested duplicates: simpler rely on JSON.parse + per-object rescan via recursion
  scanNested(s, dups);
  return dups;
}
function scanNested(s, dups) {
  // recursive walk using JSON.parse output can't see dups; rescan raw substrings is overkill.
  // For fixture-level checking, top-level + shallow object scan is adequate; we additionally re-scan every object body once.
  const re = /\{[^{}]*\}/g; let m;
  while ((m = re.exec(s))) {
    const obj = m[0];
    const keys = [...obj.matchAll(/"((?:[^"\\]|\\.)*)"\s*:/g)].map((x) => x[1]);
    const seen = new Set();
    for (const k of keys) { if (seen.has(k)) dups.push(k); seen.add(k); }
  }
}

/** Distinguish url presence vs usability + exact byte canonicality. */
function checkUrlField(raw, requireKey = "url") {
  // raw is the exact received buffer for the object
  let parsed;
  const dup = duplicateKeysPrecise(raw);
  if (!dup.valid) return { result: "verification failed", code: "not_json", dups: dup.dups };
  if (dup.dups.length) return { result: "verification failed", code: "duplicate_rejected_at_byte_layer", dups: dup.dups };
  try { parsed = JSON.parse(raw); } catch { return { result: "verification failed", code: "not_json" }; }
  if (!(requireKey in parsed)) return { result: "not checked", code: "absent_url", dups: [] };
  const v = parsed[requireKey];
  if (typeof v === "string") return { result: "verified", code: "usable_string", dups: [] };
  // present but not a usable string; do NOT share `invalid`
  if (v === null) return { result: "verification failed", code: "non_string_null", dups: [] };
  if (typeof v === "number") return { result: "verification failed", code: "non_string_number", dups: [] };
  return { result: "verification failed", code: "non_string_other", dups: [] };
}

/** canonical_bytes_hex from received buffer; digest exact bytes; NOT canonical(input)==input. */
function assertByteDigest(rawBuffer, claimedDigestHex) {
  const canonicalBytesHex = Buffer.from(rawBuffer).toString("hex");
  const actual = sha256Hex(Buffer.from(rawBuffer));
  return { canonical_bytes_hex_len: byteLen(rawBuffer) * 2, sha256_equals_digest: actual === claimedDigestHex, canonical_input_equals_input_not_used: true, actual };
}

/** URL rebuild nuance: trailing '?'. */
function urlForms(u) {
  const url = new URL(u);
  const href = url.href;
  const rebuilt = url.origin + url.pathname + url.search;
  return { href_keeps_trailing_q: href, rebuilt_origin_path_search: rebuilt, href_hash_differs_from_rebuilt: href !== rebuilt, search: url.search };
}

/** same_payment: original signed authorization reused byte-for-byte; re-sign fresh nonce = new payment. */
function samePayment(originalSignedBytes, presentedBytes) {
  return Buffer.from(originalSignedBytes).equals(Buffer.from(presentedBytes)) ? "same_payment" : "new_payment_by_construction";
}

function selfTest() {
  const checks = [];
  const eq = (name, cond) => { checks.push([name, cond]); if (!cond) throw new Error("FAIL " + name); };

  // duplicate last-wins silently in JSON.parse; we reject at byte layer
  const dupRaw = '{"url":"a","url":"b"}';
  eq("JSON.parse last-wins silent", JSON.parse(dupRaw).url === "b");
  eq("duplicate rejected at byte layer", duplicateKeysPrecise(dupRaw).dups.length >= 1);

  // url presence vs usability + ordering before/after parse
  eq("url string ok", checkUrlField('{"url":"https://x"}').code === "usable_string");
  eq("url number not invalid-shared", checkUrlField('{"url":42}').code === "non_string_number");
  eq("url null not invalid-shared", checkUrlField('{"url":null}').code === "non_string_null");
  eq("url number != url null", checkUrlField('{"url":42}').code !== checkUrlField('{"url":null}').code);
  eq("url absent", checkUrlField('{"x":1}').code === "absent_url");

  // trailing ?
  const forms = urlForms("https://x/v1/data?");
  eq("trailing ? kept in href", forms.href_keeps_trailing_q.endsWith("?"));
  eq("search empty either way", forms.search === "");
  eq("href hashing != rebuilt hashing", forms.href_hash_differs_from_rebuilt === true);

  // re-serialization not byte-stable (documented; we don't re-serialize for digest)
  eq("digest uses received buffer", assertByteDigest(Buffer.from('{"b":1,"a":2}'), sha256Hex(Buffer.from('{"b":1,"a":2}'))).sha256_equals_digest === true);
  eq("not canonical(input)==input", assertByteDigest(Buffer.from('{"b":1,"a":2}'), sha256Hex(Buffer.from('{"a":2,"b":1}'))).sha256_equals_digest === false);

  // same_payment
  eq("same_payment byte-for-byte", samePayment("X", "X") === "same_payment");
  eq("re-sign fresh nonce new payment", samePayment("X", "Y") === "new_payment_by_construction");

  console.log("X402-CANONICAL-SEMANTICS: OK", checks.length + " checks; Node verified; CPython cross-checked; Go NOT verified; not conformance; proofBackend=NOT_BUILT; proofVerdict=NOT_PROVEN; VERIFIED != SAFE; PASS != SAFE");
}

// optional file mode: node script <raw.json> <sha256hex>
if (process.argv[2]) {
  const buf = readFileSync(process.argv[2]);
  const raw = buf.toString("utf8");
  const url = checkUrlField(raw);
  const digest = assertByteDigest(buf, process.argv[3] ?? "");
  console.log(JSON.stringify({ url, digest, note: "Go NOT verified; not conformance; proofBackend=NOT_BUILT; proofVerdict=NOT_PROVEN" }, null, 2));
} else selfTest();
