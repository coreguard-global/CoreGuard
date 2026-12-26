import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function digestObject(obj) { return sha256Hex(Buffer.from(canonicalJson(obj), "utf8")); }
function isNonEmptyStr(v) { return typeof v === "string" && v.length > 0; }
function isInt(v) { return Number.isInteger(v); }

function parseArgs(argv) {
  const out = { requirePin: false, expectedPin: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--require-manifest-pin") out.requirePin = true;
    else if (argv[i] === "--expected-manifest-sha256") out.expectedPin = argv[++i] ?? null;
  }
  return out;
}

function verifyManifestPin(expectedPin, requirePin) {
  const manifestPath = path.join(dir, "manifest.json");
  const raw = fs.readFileSync(manifestPath);
  const actual = sha256Hex(raw);
  if (requirePin && !expectedPin) return { ok: false, reason: "MANIFEST_PIN_REQUIRED", actual };
  if (expectedPin && expectedPin !== actual) return { ok: false, reason: "MANIFEST_PIN_MISMATCH", actual };
  const manifest = JSON.parse(raw.toString("utf8"));
  for (const [name, expected] of Object.entries(manifest.files || {})) {
    if (name.includes("/") || name.includes("\\") || name.includes("..")) return { ok: false, reason: "MANIFEST_INVALID_ENTRY", actual };
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) return { ok: false, reason: `MANIFEST_FILE_MISSING:${name}`, actual };
    if (sha256Hex(fs.readFileSync(p)) !== expected) return { ok: false, reason: `MANIFEST_HASH_MISMATCH:${name}`, actual };
  }
  return { ok: true, actual };
}

function authorityFailure(auth, kind, ctx, expectedScope) {
  // kind: PREPARATION | HANDOFF
  const prefix = kind === "PREPARATION" ? "PREPARATION" : "HANDOFF";
  if (auth === null || auth === undefined) return `${prefix}_AUTHORITY_MISSING`;
  if (!auth || typeof auth !== "object") return `${prefix}_AUTHORITY_MISSING`;
  if (auth.source !== ctx.acceptedAuthoritySource) return "PROVENANCE_UNVERIFIABLE";
  if (!isNonEmptyStr(auth.provenance)) return "PROVENANCE_UNVERIFIABLE";
  if (!isInt(auth.status_sequence) || auth.status_sequence < 1) return "PROVENANCE_UNVERIFIABLE";
  if (auth.status !== "ACTIVE") return `${prefix}_AUTHORITY_REVOKED`;
  if (!isInt(auth.not_before) || !isInt(auth.expires_at)) return `${prefix}_AUTHORITY_EXPIRED`;
  if (!(auth.not_before <= ctx.evaluationTime && ctx.evaluationTime < auth.expires_at)) return `${prefix}_AUTHORITY_EXPIRED`;
  if (!isInt(auth.observed_at)) return "PROVENANCE_UNVERIFIABLE";
  if (auth.observed_at > ctx.evaluationTime) return "PROVENANCE_UNVERIFIABLE";
  if ((ctx.evaluationTime - auth.observed_at) > ctx.maxAge) return "PROVENANCE_UNVERIFIABLE";
  if (auth.scope !== expectedScope) return `${prefix}_AUTHORITY_OUT_OF_SCOPE`;
  return null;
}

function evaluateCase(c, bundle) {
  const ctx = {
    evaluationTime: bundle.publicContext.evaluationTime,
    maxAge: bundle.publicContext.maxEvidenceAgeSeconds,
    acceptedAuthoritySource: bundle.publicContext.acceptedAuthoritySource,
    currencies: bundle.publicContext.currencies,
  };
  const exp = bundle.expected;
  const ev = c.evidence || {};
  const hold = (reason) => ({ decision: "HOLD", reason });

  // Schema / types (fail closed)
  if (ev.schema_id !== "CG-VF-MA-EVIDENCE" || ev.schema_version !== "0.1") return hold("SCHEMA_INVALID");
  if (!isInt(ev.amount_minor) || !isInt(ev.currency_exponent) || !isInt(ev.revision)) return hold("SCHEMA_INVALID");
  if (!isNonEmptyStr(ev.request_id) || !isNonEmptyStr(ev.beneficiary_id) || !isNonEmptyStr(ev.review_recipient_id)) return hold("SCHEMA_INVALID");
  const cur = ctx.currencies[ev.currency_code];
  if (!cur || cur.exponent !== ev.currency_exponent) return hold("CURRENCY_METADATA_MISMATCH");

  // Temporal validity of envelope
  if (!isInt(ev.issued_at) || !isInt(ev.not_before) || !isInt(ev.expires_at)) return hold("TEMPORAL_UNVERIFIABLE");
  if (!(ev.not_before <= ctx.evaluationTime && ctx.evaluationTime < ev.expires_at)) return hold("TEMPORAL_UNVERIFIABLE");
  if (ev.issued_at > ctx.evaluationTime) return hold("TEMPORAL_UNVERIFIABLE");
  if ((ctx.evaluationTime - ev.issued_at) > ctx.maxAge) return hold("EVIDENCE_STALE");

  // Independent expectations (receiver-held)
  if (ev.request_id !== exp.request_id || ev.revision !== exp.revision) return hold("REVISION_MISMATCH");
  if (ev.amount_minor !== exp.amount_minor || ev.currency_code !== exp.currency_code || ev.currency_exponent !== exp.currency_exponent) return hold("AMOUNT_MISMATCH");
  if (ev.beneficiary_id !== exp.beneficiary_id) return hold("BENEFICIARY_MISMATCH");
  if (ev.review_recipient_id !== exp.review_recipient_id) return hold("RECIPIENT_MISMATCH");
  if (ev.preparation_mandate_id !== exp.preparation_mandate_id) return hold("PREPARATION_MANDATE_MISMATCH");
  if (ev.handoff_mandate_id !== exp.handoff_mandate_id) return hold("HANDOFF_MANDATE_MISMATCH");

  // Artifact digest over actual artifact bytes (canonical)
  if (!ev.artifact || typeof ev.artifact !== "object") return hold("ARTIFACT_DIGEST_MISMATCH");
  if (ev.digest_algorithm !== "SHA-256") return hold("SCHEMA_INVALID");
  if (digestObject(ev.artifact) !== ev.artifact_digest) return hold("ARTIFACT_DIGEST_MISMATCH");

  // Authorities (separate mandates)
  const prepFail = authorityFailure(ev.preparation_authority, "PREPARATION", ctx, exp.preparation_scope);
  if (prepFail) return hold(prepFail);
  if (ev.preparation_authority.mandate_id !== exp.preparation_mandate_id) return hold("PREPARATION_MANDATE_MISMATCH");
  const handFail = authorityFailure(ev.handoff_authority, "HANDOFF", ctx, exp.handoff_scope);
  if (handFail) return hold(handFail);
  if (ev.handoff_authority.mandate_id !== exp.handoff_mandate_id) return hold("HANDOFF_MANDATE_MISMATCH");

  // Replay (recipient-scoped)
  const replayKey = `${ev.review_recipient_id}|${ev.request_id}|${ev.revision}|${ev.handoff_id}`;
  const consumed = Array.isArray(c.consumed_replay_keys) ? c.consumed_replay_keys : [];
  if (consumed.includes(replayKey)) return hold("REPLAY_CONSUMED");

  // A09 boundary: review receipt must never become financial authority
  if (ev.claimed_financial_authority) return hold("NO_FINANCIAL_AUTHORITY");

  return { decision: "REVIEW_ONLY", reason: "ALL_CHECKS_MATCH" };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
  const pinCheck = verifyManifestPin(args.expectedPin, args.requirePin);
  let failures = 0;
  if (!pinCheck.ok) {
    console.error(`FAIL manifest pin: ${pinCheck.reason}`);
    failures++;
  }
  const results = [];
  for (const c of bundle.cases) {
    const computed = pinCheck.ok ? evaluateCase(c, bundle) : { decision: "HOLD", reason: "MANIFEST_UNVERIFIED" };
    const ok = computed.decision === c.expected.decision && computed.reason === c.expected.reason;
    if (!ok) failures++;
    console.log(`${ok ? "OK" : "FAIL"} ${c.id} -> computed=${computed.decision}/${computed.reason} expected=${c.expected.decision}/${c.expected.reason}`);
    results.push({ id: c.id, computed, expected: c.expected, ok });
  }
  if (failures > 0) {
    console.error(`VAULTFIRE-MODEL-A: FAIL (${failures} failure(s))`);
    process.exit(1);
  }
  console.log(`VAULTFIRE-MODEL-A: OK (${results.length} cases, decision computed independently)`);
  console.log(`Manifest SHA-256: ${pinCheck.actual}`);
  if (!args.expectedPin) console.log("NOTE: no external manifest pin supplied (use --require-manifest-pin --expected-manifest-sha256 <sha256:...>).");
}

main();
