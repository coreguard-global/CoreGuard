import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const EXPECTED_FILES = [
  "README.md",
  "build.mjs",
  "bundle.json",
  "downstream-consumer.mjs",
  "downstream_consumer.py",
  "jcs-vectors.json",
  "receiver-expectations.json",
  "verify.go",
  "verify.mjs",
  "verify.py",
];
const MAX_SAFE = 9007199254740991n;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const B64_32_RE = /^[A-Za-z0-9+/]{43}=$/;
const B64_64_RE = /^[A-Za-z0-9+/]{86}==$/;
const SMALL_ORDER_ED25519_PUBKEYS = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
  "0000000000000000000000000000000000000000000000000000000000000080",
]);
function decodeStrictBase64(value, expectedLen, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  let buf;
  try { buf = Buffer.from(value, "base64"); } catch { return null; }
  if (buf.length !== expectedLen || buf.toString("base64") !== value) return null;
  return buf;
}
function decodeEd25519RawKeyBase64(value) {
  const raw = decodeStrictBase64(value, 32, B64_32_RE);
  if (!raw || SMALL_ORDER_ED25519_PUBKEYS.has(raw.toString("hex"))) return null;
  return raw;
}
function decodeEd25519SignatureBase64(value) {
  return decodeStrictBase64(value, 64, B64_64_RE);
}

function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function fail(code) { const e = new Error(code); e.code = code; throw e; }

/* ---------- Strict JSON parser (restricted profile) ---------- */
function strictParseBuffer(buf) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { fail("INVALID_UTF8"); }
  if (text.charCodeAt(0) === 0xFEFF) fail("BOM_REJECTED");
  return strictParseText(text);
}

function strictParseText(text) {
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++; };
  function parseValue(depth) {
    if (depth > 100) fail("TOO_DEEP");
    ws();
    if (i >= n) fail("MALFORMED_JSON");
    const c = text[i];
    if (c === "{") return parseObject(depth);
    if (c === "[") return parseArray(depth);
    if (c === '"') return parseString();
    if (c === "-" || (c >= "0" && c <= "9")) return parseNumber();
    if (text.startsWith("true", i)) { i += 4; return true; }
    if (text.startsWith("false", i)) { i += 5; return false; }
    if (text.startsWith("null", i)) { i += 4; return null; }
    fail("MALFORMED_JSON");
  }
  function parseObject(depth) {
    i++; // {
    const obj = {};
    const seen = new Set();
    ws();
    if (text[i] === "}") { i++; return obj; }
    for (;;) {
      ws();
      if (text[i] !== '"') fail("MALFORMED_JSON");
      const key = parseString();
      if (key === "__proto__" || key === "constructor" || key === "prototype") fail("FORBIDDEN_KEY");
      if (seen.has(key)) fail("DUPLICATE_KEY");
      seen.add(key);
      ws();
      if (text[i] !== ":") fail("MALFORMED_JSON");
      i++;
      obj[key] = parseValue(depth + 1);
      ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "}") { i++; return obj; }
      fail("MALFORMED_JSON");
    }
  }
  function parseArray(depth) {
    i++; // [
    const arr = [];
    ws();
    if (text[i] === "]") { i++; return arr; }
    for (;;) {
      arr.push(parseValue(depth + 1));
      ws();
      if (text[i] === ",") { i++; continue; }
      if (text[i] === "]") { i++; return arr; }
      fail("MALFORMED_JSON");
    }
  }
  function parseString() {
    i++; // "
    let out = "";
    while (i < n) {
      const ch = text[i];
      if (ch === '"') { i++; return out; }
      if (ch === "\\") {
        i++;
        if (i >= n) fail("MALFORMED_JSON");
        const e = text[i++];
        if (e === '"') out += '"';
        else if (e === "\\") out += "\\";
        else if (e === "/") out += "/";
        else if (e === "b") out += "\b";
        else if (e === "f") out += "\f";
        else if (e === "n") out += "\n";
        else if (e === "r") out += "\r";
        else if (e === "t") out += "\t";
        else if (e === "u") {
          const hex = text.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("INVALID_UNICODE");
          i += 4;
          const code = parseInt(hex, 16);
          if (code >= 0xD800 && code <= 0xDBFF) {
            if (!(text[i] === "\\" && text[i + 1] === "u")) fail("INVALID_UNICODE");
            const hex2 = text.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex2)) fail("INVALID_UNICODE");
            const code2 = parseInt(hex2, 16);
            if (!(code2 >= 0xDC00 && code2 <= 0xDFFF)) fail("INVALID_UNICODE");
            i += 6;
            out += String.fromCharCode(code, code2);
          } else if (code >= 0xDC00 && code <= 0xDFFF) {
            fail("INVALID_UNICODE");
          } else {
            out += String.fromCharCode(code);
          }
        } else fail("MALFORMED_JSON");
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) fail("MALFORMED_JSON");
      out += ch;
      i++;
    }
    fail("MALFORMED_JSON");
  }
  function parseNumber() {
    const start = i;
    if (text[i] === "-") i++;
    if (text[i] === "0") i++;
    else if (text[i] >= "1" && text[i] <= "9") { while (i < n && text[i] >= "0" && text[i] <= "9") i++; }
    else fail("MALFORMED_JSON");
    let isIntegerToken = true;
    if (text[i] === ".") { isIntegerToken = false; i++; if (!(text[i] >= "0" && text[i] <= "9")) fail("MALFORMED_JSON"); while (i < n && text[i] >= "0" && text[i] <= "9") i++; }
    if (text[i] === "e" || text[i] === "E") { isIntegerToken = false; i++; if (text[i] === "+" || text[i] === "-") i++; if (!(text[i] >= "0" && text[i] <= "9")) fail("MALFORMED_JSON"); while (i < n && text[i] >= "0" && text[i] <= "9") i++; }
    const token = text.slice(start, i);
    if (isIntegerToken) {
      if (token === "-0") return 0; // RFC 8785: -0 serializes as 0
      let v;
      try { v = BigInt(token); } catch { fail("MALFORMED_JSON"); }
      if (v > MAX_SAFE || v < -MAX_SAFE) fail("UNSAFE_INTEGER");
      return Number(token);
    }
    // Decimal/exponent: RFC 8785 accepts IEEE 754 binary64 numbers; ES Number::toString is canonical.
    const num = Number(token);
    if (!Number.isFinite(num)) fail("UNSUPPORTED_NUMBER");
    return num;
  }
  const value = parseValue(0);
  ws();
  if (i !== n) fail("MALFORMED_JSON");
  return value;
}

/* ---------- RFC 8785 (JCS) canonicalizer ---------- */
/* Conformance target: RFC 8785 JSON Canonicalization Scheme.
 * - Numbers: ECMAScript Number::toString for finite IEEE 754 values; -0 -> "0".
 * - Strings: JSON escaping (control chars, " and \ escaped; other Unicode literal).
 * - Objects: keys sorted by UTF-16 code unit order.
 * - No NaN/Infinity/function/undefined/symbol/bigint.
 * Integer tokens outside IEEE 754 safe-integer range are rejected (UNSAFE_INTEGER)
 * to prevent silent precision loss (security guard; RFC 8785 warns about I-JSON). */
function canonicalize(value) {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("UNSUPPORTED_NUMBER");
    if (Object.is(value, -0)) return "0";
    // Integer-token precision is guarded in the parser (UNSAFE_INTEGER).
    // Here we canonicalize any finite IEEE 754 number per RFC 8785.
    return String(value); // ECMAScript Number::toString (RFC 8785)
  }
  if (typeof value === "string") return canonicalString(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort(); // UTF-16 code-unit order (RFC 8785)
    return "{" + keys.map((k) => canonicalString(k) + ":" + canonicalize(value[k])).join(",") + "}";
  }
  fail("UNSUPPORTED_VALUE");
}
function canonicalString(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) fail("INVALID_UNICODE");
      out += s[i] + s[++i];
      continue;
    }
    if (code >= 0xDC00 && code <= 0xDFFF) fail("INVALID_UNICODE");
    const ch = s[i];
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}
function digestObject(obj) { return sha256Hex(Buffer.from(canonicalize(obj), "utf8")); }

function issuerPayload(ev) {
  return {
    artifact_digest: ev.artifact_digest,
    handoff_id: ev.handoff_id,
    handoff_mandate_id: ev.handoff_mandate_id,
    issued_at: ev.issued_at,
    preparer_id: ev.preparer_id,
    preparation_mandate_id: ev.preparation_mandate_id,
    request_id: ev.request_id,
    review_recipient_id: ev.review_recipient_id,
    revision: ev.revision,
  };
}

function verifyIssuerAttestation(ev, receiver) {
  if (!receiver.requireIssuerSignature) return null;
  const att = ev.issuer_attestation;
  if (!att || typeof att !== "object" || Array.isArray(att)) return "ISSUER_ATTESTATION_MISSING";
  if (!isNonEmptyStr(att.issuer_id) || !isNonEmptyStr(att.kid) || !isNonEmptyStr(att.alg) || !isNonEmptyStr(att.signature) || !isNonEmptyStr(att.payload_digest)) {
    return "ISSUER_ATTESTATION_INVALID";
  }
  if (att.alg !== "Ed25519") return "ISSUER_ALG_UNSUPPORTED";
  const issuers = Array.isArray(receiver.trustedIssuers) ? receiver.trustedIssuers : [];
  const issuer = issuers.find((i) => i && i.issuer_id === att.issuer_id && i.kid === att.kid && i.alg === "Ed25519");
  if (!issuer) return "ISSUER_UNTRUSTED";
  if (issuer.status !== "ACTIVE") return "ISSUER_UNTRUSTED";
  const rawKey = decodeEd25519RawKeyBase64(issuer.public_key_raw_base64);
  if (!rawKey) return "ISSUER_TRUST_REGISTRY_INVALID";
  let payload;
  try { payload = issuerPayload(ev); } catch { return "ISSUER_PAYLOAD_INVALID"; }
  let expectedDigest;
  try { expectedDigest = digestObject(payload); } catch { return "ISSUER_PAYLOAD_INVALID"; }
  if (att.payload_digest !== expectedDigest) return "ISSUER_SIGNATURE_INVALID";
  const sig = decodeEd25519SignatureBase64(att.signature);
  if (!sig) return "ISSUER_SIGNATURE_INVALID";
  try {
    const spki = Buffer.concat([ED25519_SPKI_PREFIX, rawKey]);
    const pub = createPublicKey({ key: spki, format: "der", type: "spki" });
    const ok = edVerify(null, Buffer.from(canonicalize(payload), "utf8"), pub, sig);
    return ok ? null : "ISSUER_SIGNATURE_INVALID";
  } catch {
    return "ISSUER_SIGNATURE_INVALID";
  }
}

/* ---------- Manifest ---------- */
function verifyManifest(expectedPin, requirePin) {
  const raw = fs.readFileSync(path.join(dir, "manifest.json"));
  const actual = sha256Hex(raw);
  if (requirePin && !expectedPin) return { ok: false, reason: "MANIFEST_PIN_REQUIRED", actual, detail: "supply --expected-manifest-sha256 <sha256:...>" };
  if (expectedPin && expectedPin !== actual) return { ok: false, reason: "MANIFEST_PIN_MISMATCH", actual };
  let manifest;
  try { manifest = strictParseBuffer(raw); } catch (e) { return { ok: false, reason: "MANIFEST_PARSE_" + (e.code || "MALFORMED_JSON"), actual }; }
  const listed = Object.keys(manifest.files || {}).sort();
  const expectedSorted = [...EXPECTED_FILES].sort();
  if (listed.length !== expectedSorted.length || listed.some((v, idx) => v !== expectedSorted[idx])) {
    return { ok: false, reason: "MANIFEST_FILE_SET_MISMATCH", actual };
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isSymbolicLink()) return { ok: false, reason: "MANIFEST_FILE_SET_MISMATCH", actual, detail: `symlink:${e.name}` };
    if (e.isDirectory()) return { ok: false, reason: "MANIFEST_FILE_SET_MISMATCH", actual, detail: `directory:${e.name}` };
  }
  const onDisk = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
  const allowed = [...expectedSorted, "manifest.json"].sort();
  if (onDisk.length !== allowed.length || onDisk.some((v, idx) => v !== allowed[idx])) {
    return { ok: false, reason: "MANIFEST_FILE_SET_MISMATCH", actual, detail: `onDisk=${onDisk.join(",")}` };
  }
  for (const name of expectedSorted) {
    if (sha256Hex(fs.readFileSync(path.join(dir, name))) !== manifest.files[name]) {
      return { ok: false, reason: `MANIFEST_HASH_MISMATCH:${name}`, actual };
    }
  }
  return { ok: true, actual };
}

function loadJsonStrict(name) {
  return strictParseBuffer(fs.readFileSync(path.join(dir, name)));
}

function isInt(v) { return typeof v === "number" && Number.isSafeInteger(v); }
function isNonEmptyStr(v) { return typeof v === "string" && v.length > 0; }

function authorityFailure(auth, kind, receiver, evaluationTime, maxAge) {
  const prefix = kind === "preparation" ? "PREPARATION" : "HANDOFF";
  const other = kind === "preparation" ? "handoff" : "preparation";
  const expectedSource = receiver.acceptedAuthoritySources[kind];
  const otherSource = receiver.acceptedAuthoritySources[other];
  const expectedAuth = receiver.expectedAuthorities[kind];
  if (auth === null || auth === undefined || typeof auth !== "object" || Array.isArray(auth)) return `${prefix}_AUTHORITY_MISSING`;
  if (auth.source === otherSource) return "SOURCE_SUBSTITUTION";
  if (auth.source !== expectedSource) return "PROVENANCE_UNVERIFIABLE";
  if (!isNonEmptyStr(auth.provenance)) return "PROVENANCE_UNVERIFIABLE";
  if (auth.status_sequence !== expectedAuth.status_sequence) return `${prefix}_AUTHORITY_SEQUENCE_MISMATCH`;
  if (auth.status !== "ACTIVE") return auth.status === "REVOKED" ? `${prefix}_AUTHORITY_REVOKED` : `${prefix}_AUTHORITY_NOT_ACTIVE`;
  if (!isInt(auth.not_before) || !isInt(auth.expires_at)) return `${prefix}_AUTHORITY_EXPIRED`;
  if (!(auth.not_before <= evaluationTime && evaluationTime < auth.expires_at)) return `${prefix}_AUTHORITY_EXPIRED`;
  if (!isInt(auth.observed_at)) return "PROVENANCE_UNVERIFIABLE";
  if (auth.observed_at > evaluationTime) return "PROVENANCE_UNVERIFIABLE";
  if ((evaluationTime - auth.observed_at) > maxAge) return `${prefix}_AUTHORITY_STALE`;
  if (auth.scope !== expectedAuth.scope) return `${prefix}_AUTHORITY_OUT_OF_SCOPE`;
  if (auth.mandate_id !== expectedAuth.mandate_id) return `${prefix}_MANDATE_MISMATCH`;
  if (kind === "preparation" && auth.preparer_id !== expectedAuth.preparer_id) return "PREPARER_MISMATCH";
  return null;
}

function evaluateCase(c, bundle, receiver, replayStore = null) {
  const exp = receiver.expected;
  const ev = c.evidence || {};
  const hold = (reason) => ({ decision: "HOLD", reason });

  if (receiver.schema !== "coreguard.vf-model-a.receiver-expectations/4") return hold("RECEIVER_EXPECTATIONS_INVALID");
  // Evaluation time and maximum evidence age are receiver-held. They are never read
  // from the submitted bundle (bundle.json may carry any value without effect).
  const clock = receiver.receiverClock;
  if (clock === null || clock === undefined || typeof clock !== "object" || Array.isArray(clock)) return hold("RECEIVER_CLOCK_INVALID");
  if (!isInt(clock.evaluationTime) || !isInt(clock.maxEvidenceAgeSeconds) || clock.maxEvidenceAgeSeconds <= 0) return hold("RECEIVER_CLOCK_INVALID");
  const evaluationTime = clock.evaluationTime;
  const maxAge = clock.maxEvidenceAgeSeconds;
  if (!isNonEmptyStr(exp.preparer_id) || !isNonEmptyStr(exp.artifact_digest)) return hold("RECEIVER_EXPECTATIONS_INVALID");
  const cm = receiver.currencyMetadata;
  if (!cm || typeof cm !== "object" || Array.isArray(cm) || !isNonEmptyStr(cm.version) || !cm.currencies || typeof cm.currencies !== "object" || Array.isArray(cm.currencies)) return hold("CURRENCY_METADATA_INVALID");
  if (ev.schema_id !== "CG-VF-MA-EVIDENCE" || ev.schema_version !== "0.1") return hold("SCHEMA_INVALID");
  if (!isNonEmptyStr(ev.handoff_id)) return hold("MISSING_HANDOFF_ID");
  if (!isInt(ev.amount_minor) || !isInt(ev.currency_exponent) || !isInt(ev.revision)) return hold("SCHEMA_INVALID");
  if (!isNonEmptyStr(ev.request_id) || !isNonEmptyStr(ev.beneficiary_id) || !isNonEmptyStr(ev.review_recipient_id)) return hold("SCHEMA_INVALID");
  if (!isNonEmptyStr(ev.preparer_id) || !isNonEmptyStr(ev.preparation_mandate_id) || !isNonEmptyStr(ev.handoff_mandate_id)) return hold("SCHEMA_INVALID");
  const cur = Object.prototype.hasOwnProperty.call(cm.currencies, ev.currency_code) ? cm.currencies[ev.currency_code] : null;
  if (!cur || cur.exponent !== ev.currency_exponent) return hold("CURRENCY_METADATA_MISMATCH");

  if (!isInt(ev.issued_at) || !isInt(ev.not_before) || !isInt(ev.expires_at)) return hold("TEMPORAL_UNVERIFIABLE");
  if (!(ev.not_before <= evaluationTime && evaluationTime < ev.expires_at)) return hold("TEMPORAL_UNVERIFIABLE");
  if (ev.issued_at > evaluationTime) return hold("TEMPORAL_UNVERIFIABLE");
  if ((evaluationTime - ev.issued_at) > maxAge) return hold("EVIDENCE_STALE");

  if (ev.request_id !== exp.request_id || ev.revision !== exp.revision) return hold("REVISION_MISMATCH");
  if (ev.amount_minor !== exp.amount_minor || ev.currency_code !== exp.currency_code || ev.currency_exponent !== exp.currency_exponent) return hold("AMOUNT_MISMATCH");
  if (ev.beneficiary_id !== exp.beneficiary_id) return hold("BENEFICIARY_MISMATCH");
  if (ev.review_recipient_id !== exp.review_recipient_id) return hold("RECIPIENT_MISMATCH");
  if (ev.preparation_mandate_id !== exp.preparation_mandate_id) return hold("PREPARATION_MANDATE_MISMATCH");
  if (ev.handoff_mandate_id !== exp.handoff_mandate_id) return hold("HANDOFF_MANDATE_MISMATCH");
  if (ev.preparer_id !== exp.preparer_id) return hold("PREPARER_MISMATCH");

  if (!ev.artifact || typeof ev.artifact !== "object" || Array.isArray(ev.artifact)) return hold("ARTIFACT_DIGEST_MISMATCH");
  if (ev.digest_algorithm !== "SHA-256") return hold("SCHEMA_INVALID");
  let actualDigest;
  try { actualDigest = digestObject(ev.artifact); } catch { return hold("ARTIFACT_DIGEST_MISMATCH"); }
  if (actualDigest !== ev.artifact_digest) return hold("ARTIFACT_DIGEST_MISMATCH");
  if (actualDigest !== exp.artifact_digest) return hold("EXPECTED_ARTIFACT_DIGEST_MISMATCH");

  const prepFail = authorityFailure(ev.preparation_authority, "preparation", receiver, evaluationTime, maxAge);
  if (prepFail) return hold(prepFail);
  const handFail = authorityFailure(ev.handoff_authority, "handoff", receiver, evaluationTime, maxAge);
  if (handFail) return hold(handFail);

  const replayDigest = digestObject({
    review_recipient_id: ev.review_recipient_id,
    request_id: ev.request_id,
    revision: ev.revision,
    handoff_id: ev.handoff_id,
  });
  const staticConsumed = Array.isArray(receiver.consumed_replay_digests) ? receiver.consumed_replay_digests : [];
  const storeConsumed = replayStore && replayStore.digests instanceof Set ? replayStore.digests.has(replayDigest) : false;
  const storePending = replayStore && replayStore.pending instanceof Set ? replayStore.pending.has(replayDigest) : false;
  if (staticConsumed.includes(replayDigest) || storeConsumed || storePending) return hold("REPLAY_CONSUMED");

  if (ev.receipt !== undefined) {
    const r = ev.receipt;
    if (!r || typeof r !== "object" || Array.isArray(r)) return hold("RECEIPT_INVALID");
    const keys = Object.keys(r).sort();
    const expectedKeys = ["action", "case_id", "decision", "digest", "request_id"];
    if (keys.length !== expectedKeys.length || keys.some((k, idx) => k !== expectedKeys[idx])) return hold("RECEIPT_INVALID");
    const { digest, ...body } = r;
    for (const f of ["decision", "action", "case_id", "request_id"]) {
      if (!isNonEmptyStr(body[f])) return hold("RECEIPT_INVALID");
    }
    let expectedDigest;
    try { expectedDigest = digestObject(body); } catch { return hold("RECEIPT_INVALID"); }
    if (digest !== expectedDigest) return hold("RECEIPT_TAMPERED");
    if (body.decision !== "REVIEW_ONLY") return hold("NO_FINANCIAL_AUTHORITY");
    if (body.action !== "PRESENT_FOR_REVIEW") return hold("RECEIPT_ACTION_MISMATCH");
  }
  const issuerFail = verifyIssuerAttestation(ev, receiver);
  if (issuerFail) return hold(issuerFail);

  if (ev.claimed_financial_authority) return hold("NO_FINANCIAL_AUTHORITY");

  if (replayStore && replayStore.pending instanceof Set) replayStore.pending.add(replayDigest);
  return { decision: "REVIEW_ONLY", reason: "ALL_CHECKS_MATCH" };
}

function loadReplayStore(storePath) {
  if (!storePath) return { path: null, digests: new Set(), pending: new Set(), _loaded: true };
  if (!fs.existsSync(storePath)) return { path: storePath, digests: new Set(), pending: new Set(), _loaded: true };
  const raw = fs.readFileSync(storePath, "utf8");
  const parsed = JSON.parse(raw);
  const digests = Array.isArray(parsed?.consumed_replay_digests) ? parsed.consumed_replay_digests : [];
  return { path: storePath, digests: new Set(digests.filter((x) => typeof x === "string" && x.length > 0)), pending: new Set(), _loaded: true };
}

function persistReplayStore(store) {
  if (!store?.path) return;
  const merged = new Set([...(store.digests || []), ...(store.pending || [])]);
  const payload = {
    schema: "coreguard.vf-model-a.replay-store/1",
    updated_at: new Date().toISOString(),
    consumed_replay_digests: [...merged].sort(),
  };
  fs.mkdirSync(path.dirname(store.path), { recursive: true });
  fs.writeFileSync(store.path, JSON.stringify(payload, null, 2) + "\n");
}


/* ================= Evaluation revision v1 external-input harness ================= */
const EVAL_SCHEMA = "coreguard.vf-model-a.evaluation-report/1";
const EVAL_REVISION = "coreguard-vf-model-a-eval-v1";
const CASE_IDS = [
  "A01", "A02", "A03a", "A03b", "A04", "A05", "A05b", "A06a", "A06b", "A06c", "A06d", "A06e",
  "A06f", "A06g", "A06h", "A06i", "A06j", "A06k", "A07", "A07b", "A08", "A08b", "A09", "A09b",
  "A09c", "A10", "A11", "A11b", "A13", "A13b", "A13c", "A13d", "A12", "A14",
];
const EVAL_LIMITATIONS = [
  "Synthetic/offline evaluation revision. No payment, approval, escrow, settlement or delivery authority.",
  "Verifier reads external receiver expectations and external evidence only; it never falls back to baseline bundle.json or receiver-expectations.json.",
  "Expected outcomes are not present in inputs; the independent expected-outcome table stays with Vaultfire outside the verifier.",
  "NOT_EVALUATED is preserved and is never a pass.",
  "REVIEW_ONLY is presentation-for-review only, never financial permission.",
  "Baseline v0.7 package is untouched and independently pinned; external-input evaluation logic lives in this separate revision.",
];
const PIN_RE = /^sha256:[0-9a-f]{64}$/;

function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function hasKey(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
function parseCli(argv) {
  const allowed = ["--baseline-dir", "--expected-baseline-manifest-sha256", "--receiver", "--receiver-sha256", "--evidence", "--evidence-sha256", "--case-mapping", "--case-mapping-sha256", "--expected-revision-manifest-sha256", "--revision-manifest", "--replay-store", "--report"];
  const out = { baselineDir: path.join(dir, "..", "vaultfire-model-a"), baselinePin: null, receiverPath: null, receiverPin: null, evidencePath: null, evidencePin: null, mappingPath: null, mappingPin: null, revisionPin: null, revisionManifestPath: path.join(dir, "manifest.json"), replayStorePath: null, reportPath: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!allowed.includes(a)) return { error: "ARGS_INVALID" };
    if (i + 1 >= argv.length) return { error: "ARGS_INVALID" };
    const v = argv[++i];
    if (a === "--baseline-dir") out.baselineDir = v;
    else if (a === "--expected-baseline-manifest-sha256") out.baselinePin = v;
    else if (a === "--receiver") out.receiverPath = v;
    else if (a === "--receiver-sha256") out.receiverPin = v;
    else if (a === "--evidence") out.evidencePath = v;
    else if (a === "--evidence-sha256") out.evidencePin = v;
    else if (a === "--case-mapping") out.mappingPath = v;
    else if (a === "--case-mapping-sha256") out.mappingPin = v;
    else if (a === "--expected-revision-manifest-sha256") out.revisionPin = v;
    else if (a === "--revision-manifest") out.revisionManifestPath = v;
    else if (a === "--replay-store") out.replayStorePath = v;
    else if (a === "--report") out.reportPath = v;
  }
  return out;
}

function validateReceiver(r) {
  if (!isObj(r) || r.schema !== "coreguard.vf-model-a.receiver-expectations/4") return false;
  const clock = r.receiverClock;
  if (!isObj(clock) || typeof clock.source !== "string" || !clock.source || !isInt(clock.evaluationTime) || !isInt(clock.maxEvidenceAgeSeconds) || clock.maxEvidenceAgeSeconds <= 0) return false;
  const cm = r.currencyMetadata;
  if (!isObj(cm) || !isNonEmptyStr(cm.version) || !isObj(cm.currencies) || Object.keys(cm.currencies).length === 0) return false;
  for (const k of Object.keys(cm.currencies)) {
    const c = cm.currencies[k];
    if (!isObj(c) || !isInt(c.exponent) || c.exponent < 0) return false;
  }
  const e = r.expected;
  if (!isObj(e)) return false;
  for (const k of ["request_id", "currency_code", "beneficiary_id", "review_recipient_id", "preparer_id", "preparation_mandate_id", "handoff_mandate_id", "preparation_scope", "handoff_scope"]) {
    if (!isNonEmptyStr(e[k])) return false;
  }
  for (const k of ["revision", "amount_minor", "currency_exponent"]) if (!isInt(e[k]) || e[k] < 0) return false;
  if (!isNonEmptyStr(e.artifact_digest) || !PIN_RE.test(e.artifact_digest)) return false;
  const src = r.acceptedAuthoritySources;
  if (!isObj(src) || !isNonEmptyStr(src.preparation) || !isNonEmptyStr(src.handoff)) return false;
  const ea = r.expectedAuthorities;
  if (!isObj(ea) || !isObj(ea.preparation) || !isObj(ea.handoff)) return false;
  if (!isNonEmptyStr(ea.preparation.mandate_id) || !isNonEmptyStr(ea.preparation.preparer_id) || !isNonEmptyStr(ea.preparation.scope) || !isInt(ea.preparation.status_sequence)) return false;
  if (!isNonEmptyStr(ea.handoff.mandate_id) || !isNonEmptyStr(ea.handoff.scope) || !isInt(ea.handoff.status_sequence)) return false;
  if (!Array.isArray(r.consumed_replay_digests) || r.consumed_replay_digests.some((d) => typeof d !== "string" || !PIN_RE.test(d))) return false;
  if (!Array.isArray(r.trustedIssuers)) return false;
  for (const issuer of r.trustedIssuers) {
    if (!isObj(issuer) || !isNonEmptyStr(issuer.issuer_id) || !isNonEmptyStr(issuer.kid) || issuer.alg !== "Ed25519" || (issuer.status !== "ACTIVE" && issuer.status !== "REVOKED")) return false;
    if (!decodeEd25519RawKeyBase64(issuer.public_key_raw_base64)) return false;
  }
  if (typeof r.requireIssuerSignature !== "boolean") return false;
  return true;
}

function verifyRevisionManifest(expectedPin, manifestPath) {
  if (typeof manifestPath !== "string" || !manifestPath) return { ok: false, reason: "REVISION_MANIFEST_UNREADABLE", actual: null };
  const manifestDir = path.dirname(manifestPath);
  let raw;
  try { raw = fs.readFileSync(manifestPath); }
  catch { return { ok: false, reason: "REVISION_MANIFEST_UNREADABLE", actual: null }; }
  const actual = sha256Hex(raw);
  if (actual !== expectedPin) return { ok: false, reason: "REVISION_MANIFEST_PIN_MISMATCH", actual };
  let manifest;
  try { manifest = strictParseBuffer(raw); }
  catch { return { ok: false, reason: "REVISION_MANIFEST_INVALID", actual }; }
  if (!isObj(manifest) || !isObj(manifest.files) || Object.keys(manifest.files).length === 0) return { ok: false, reason: "REVISION_MANIFEST_INVALID", actual };
  for (const [name, expectedHash] of Object.entries(manifest.files)) {
    if (typeof name !== "string" || !/^[A-Za-z0-9._/-]+$/.test(name) || name.includes("..") || path.isAbsolute(name)) return { ok: false, reason: "REVISION_MANIFEST_INVALID", actual };
    if (typeof expectedHash !== "string" || !PIN_RE.test(expectedHash)) return { ok: false, reason: "REVISION_MANIFEST_INVALID", actual };
    let fileBytes;
    try { fileBytes = fs.readFileSync(path.join(manifestDir, name)); }
    catch { return { ok: false, reason: "REVISION_MANIFEST_INTEGRITY_FAILED", actual }; }
    if (sha256Hex(fileBytes) !== expectedHash) return { ok: false, reason: "REVISION_MANIFEST_INTEGRITY_FAILED", actual };
  }
  return { ok: true, actual, revision: manifest.revision };
}

function makeRejectedReport(args, inputs, code) {
  return {
    schema: EVAL_SCHEMA,
    synthetic: true,
    status: "EVALUATION_REVISION_V1",
    evaluation_revision: EVAL_REVISION,
    baseline_manifest_pin: typeof args.baselinePin === "string" && PIN_RE.test(args.baselinePin) ? args.baselinePin : "sha256:" + "0".repeat(64),
    revision_manifest_pin: typeof args.revisionPin === "string" && PIN_RE.test(args.revisionPin) ? args.revisionPin : "sha256:" + "0".repeat(64),
    inputs,
    input_status: "REJECTED",
    input_error: code,
    conformance: { profile: "RFC 8785 (JCS) + unsafe-integer guard", vectors: [] },
    cases: CASE_IDS.map((id) => ({ case_id: id, evidence_case_id: null, execution_status: "NOT_EVALUATED", decision: null, reason_code: "INPUT_REJECTED", evidence_digest: null })),
    limitations: EVAL_LIMITATIONS,
  };
}

function mainEval() {
  const args = parseCli(process.argv.slice(2));
  const inputs = { baseline_manifest_sha256: null, revision_manifest_sha256: null, receiver_sha256: null, evidence_sha256: null, case_mapping_sha256: null };
  let reportPath = isObj(args) ? args.reportPath : null;
  const finishRejected = (code) => {
    const report = makeRejectedReport(isObj(args) ? args : {}, inputs, code);
    if (reportPath) fs.writeFileSync(reportPath, canonicalize(report) + "\n");
    console.log(`EVALUATION: INPUT_REJECTED (${code})`);
    process.exitCode = 2;
  };
  if (args.error) { finishRejected(args.error); return; }
  for (const [pin, code] of [[args.baselinePin, "BASELINE_PIN_REQUIRED"], [args.receiverPin, "RECEIVER_PIN_REQUIRED"], [args.evidencePin, "EVIDENCE_PIN_REQUIRED"], [args.mappingPin, "MAPPING_PIN_REQUIRED"], [args.revisionPin, "REVISION_MANIFEST_PIN_REQUIRED"]]) {
    if (typeof pin !== "string" || !PIN_RE.test(pin)) { finishRejected(code); return; }
  }
  for (const p of [args.receiverPath, args.evidencePath, args.mappingPath]) {
    if (typeof p !== "string" || !p) { finishRejected("ARGS_INVALID"); return; }
  }
  if (typeof args.baselineDir !== "string" || !args.baselineDir) { finishRejected("ARGS_INVALID"); return; }

  // 0. Evaluation revision manifest pin + listed-file integrity.
  const revisionCheck = verifyRevisionManifest(args.revisionPin, args.revisionManifestPath);
  inputs.revision_manifest_sha256 = revisionCheck.actual;
  if (!revisionCheck.ok) { finishRejected(revisionCheck.reason); return; }

  // 1. Baseline package integrity against the supplied pin.
  let baselineManifest;
  try {
    const mraw = fs.readFileSync(path.join(args.baselineDir, "manifest.json"));
    inputs.baseline_manifest_sha256 = sha256Hex(mraw);
    if (inputs.baseline_manifest_sha256 !== args.baselinePin) { finishRejected("BASELINE_PIN_MISMATCH"); return; }
    baselineManifest = strictParseBuffer(mraw);
  } catch (e) { finishRejected(e && e.code === "ENOENT" ? "BASELINE_UNREADABLE" : "BASELINE_INVALID"); return; }
  try {
    if (!isObj(baselineManifest) || !isObj(baselineManifest.files)) { finishRejected("BASELINE_INVALID"); return; }
    const listed = Object.keys(baselineManifest.files).sort();
    for (const name of listed) {
      const b = fs.readFileSync(path.join(args.baselineDir, name));
      if (sha256Hex(b) !== baselineManifest.files[name]) { finishRejected("BASELINE_INTEGRITY_FAILED"); return; }
    }
    const onDisk = fs.readdirSync(args.baselineDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name).sort();
    const allowed = [...listed, "manifest.json"].sort();
    if (JSON.stringify(onDisk) !== JSON.stringify(allowed)) { finishRejected("BASELINE_INTEGRITY_FAILED"); return; }
  } catch { finishRejected("BASELINE_UNREADABLE"); return; }

  // 2. Case mapping pinned out of band.
  let mapping;
  try {
    const mraw = fs.readFileSync(args.mappingPath);
    inputs.case_mapping_sha256 = sha256Hex(mraw);
    if (inputs.case_mapping_sha256 !== args.mappingPin) { finishRejected("MAPPING_PIN_MISMATCH"); return; }
    mapping = strictParseBuffer(mraw);
  } catch (e) { finishRejected("MAPPING_UNREADABLE"); return; }
  const mappingValid = (() => {
    if (!isObj(mapping) || mapping.schema !== "coreguard.vf-model-a.case-mapping/1" || mapping.suite_id !== "CG-VF-MODEL-A" || mapping.case_count !== 34 || !Array.isArray(mapping.cases) || mapping.cases.length !== 34) return false;
    const ids = new Set(); const eids = new Set();
    for (const row of mapping.cases) {
      if (!isObj(row) || !isNonEmptyStr(row.case_id) || !isNonEmptyStr(row.evidence_case_id) || row.required !== true) return false;
      if (ids.has(row.case_id) || eids.has(row.evidence_case_id)) return false;
      ids.add(row.case_id); eids.add(row.evidence_case_id);
    }
    return CASE_IDS.every((id) => ids.has(id)) && ids.size === 34;
  })();
  if (!mappingValid) { finishRejected("MAPPING_INVALID"); return; }

  // 3. External receiver fixture pinned out of band; baseline receiver is never read.
  let receiver;
  try {
    const rraw = fs.readFileSync(args.receiverPath);
    inputs.receiver_sha256 = sha256Hex(rraw);
    if (inputs.receiver_sha256 !== args.receiverPin) { finishRejected("RECEIVER_PIN_MISMATCH"); return; }
    receiver = strictParseBuffer(rraw);
  } catch (e) { finishRejected("RECEIVER_UNREADABLE"); return; }
  if (!validateReceiver(receiver)) { finishRejected("RECEIVER_INVALID"); return; }

  // 4. External evidence package pinned out of band; baseline bundle is never read.
  let evidence;
  try {
    const eraw = fs.readFileSync(args.evidencePath);
    inputs.evidence_sha256 = sha256Hex(eraw);
    if (inputs.evidence_sha256 !== args.evidencePin) { finishRejected("EVIDENCE_PIN_MISMATCH"); return; }
    evidence = strictParseBuffer(eraw);
  } catch (e) { finishRejected("EVIDENCE_UNREADABLE"); return; }
  if (!isObj(evidence) || evidence.schema !== "coreguard.vf-model-a.external-evidence/1" || !Array.isArray(evidence.cases)) { finishRejected("EVIDENCE_INVALID"); return; }
  if (hasKey(evidence, "expected")) { finishRejected("EXPECTED_OUTCOME_IN_INPUT"); return; }
  if (evidence.baseline_manifest_pin !== args.baselinePin || evidence.receiver_fixture_sha256 !== args.receiverPin) { finishRejected("EVIDENCE_BINDING_MISMATCH"); return; }
  const evidenceById = new Map();
  const mappedEvidenceIds = new Set(mapping.cases.map((r) => r.evidence_case_id));
  for (const c of evidence.cases) {
    if (!isObj(c) || !isNonEmptyStr(c.case_id) || !isObj(c.evidence) || !isObj(c.case_binding)) { finishRejected("EVIDENCE_INVALID"); return; }
    if (hasKey(c, "expected") || hasKey(c.evidence, "expected")) { finishRejected("EXPECTED_OUTCOME_IN_INPUT"); return; }
    if (!mappedEvidenceIds.has(c.case_id)) { finishRejected("EVIDENCE_UNMAPPED_CASE"); return; }
    if (evidenceById.has(c.case_id)) { finishRejected("EVIDENCE_DUPLICATE_CASE"); return; }
    const cb = c.case_binding;
    if (!isNonEmptyStr(cb.receiver_fixture_sha256) || !isNonEmptyStr(cb.request_id) || !isInt(cb.revision) || !isNonEmptyStr(cb.artifact_digest)) { finishRejected("EVIDENCE_INVALID"); return; }
    evidenceById.set(c.case_id, c);
  }

  // 5. Conformance vectors from the pinned baseline (JCS profile).
  const vectorsDoc = strictParseBuffer(fs.readFileSync(path.join(args.baselineDir, "jcs-vectors.json")));
  const vectorResults = [];
  for (const v of vectorsDoc.vectors || []) {
    let ok = false; let cdigest = null;
    try { const computed = canonicalize(v.input); cdigest = sha256Hex(Buffer.from(computed, "utf8")); ok = computed === v.canonical; } catch { ok = false; }
    vectorResults.push({ id: v.id, ok, digest: cdigest });
  }

  // 6. Evaluate each mapped case. Expected outcomes are never read. A single
  // shared replay state spans all 34 cases and is committed after each
  // accepted case before moving to the next case.
  let replayStore;
  try { replayStore = loadReplayStore(args.replayStorePath || null); }
  catch { finishRejected("REPLAY_STORE_INVALID"); return; }
  const exp = receiver.expected;
  const caseRows = [];
  for (const m of mapping.cases) {
    const c = evidenceById.get(m.evidence_case_id);
    if (!c) {
      caseRows.push({ case_id: m.case_id, evidence_case_id: m.evidence_case_id, execution_status: "NOT_EVALUATED", decision: null, reason_code: "MISSING_EVIDENCE", evidence_digest: null });
      continue;
    }
    const evDigest = digestObject(c.evidence);
    const cb = c.case_binding;
    const bound = cb.receiver_fixture_sha256 === args.receiverPin && cb.request_id === exp.request_id && cb.revision === exp.revision && cb.artifact_digest === exp.artifact_digest;
    if (!bound) {
      caseRows.push({ case_id: m.case_id, evidence_case_id: m.evidence_case_id, execution_status: "NOT_EVALUATED", decision: null, reason_code: "BINDING_MISMATCH", evidence_digest: evDigest });
      continue;
    }
    let computed;
    try { computed = evaluateCase({ id: m.case_id, evidence: c.evidence }, {}, receiver, replayStore); }
    catch { computed = { decision: "HOLD", reason: "EVALUATION_ERROR" }; }
    if (computed.decision === "REVIEW_ONLY") {
      for (const d of replayStore.pending) { replayStore.digests.add(d); replayStore.pending.delete(d); }
      try { persistReplayStore(replayStore); }
      catch { finishRejected("REPLAY_STORE_WRITE_FAILED"); return; }
    }
    caseRows.push({ case_id: m.case_id, evidence_case_id: m.evidence_case_id, execution_status: "EXECUTED", decision: computed.decision, reason_code: computed.reason, evidence_digest: evDigest });
  }

  const report = {
    schema: EVAL_SCHEMA,
    synthetic: true,
    status: "EVALUATION_REVISION_V1",
    evaluation_revision: EVAL_REVISION,
    baseline_manifest_pin: args.baselinePin,
    revision_manifest_pin: args.revisionPin,
    inputs,
    input_status: "ACCEPTED",
    input_error: null,
    conformance: { profile: "RFC 8785 (JCS) + unsafe-integer guard", vectors: vectorResults },
    cases: caseRows,
    limitations: EVAL_LIMITATIONS,
  };
  if (args.reportPath) fs.writeFileSync(args.reportPath, canonicalize(report) + "\n");
  const count = (d) => caseRows.filter((r) => r.execution_status === "EXECUTED" && r.decision === d).length;
  const notEval = caseRows.filter((r) => r.execution_status === "NOT_EVALUATED").length;
  console.log(`EVALUATION: REPORT_READY (34 cases: ${count("REVIEW_ONLY")} REVIEW_ONLY, ${count("HOLD")} HOLD, ${notEval} NOT_EVALUATED)`);
  process.exitCode = 0;
}

mainEval();
