#!/usr/bin/env node
// Self-contained cold verifier for the AER-1 Native Record Bridge (Milestone 3).
//
// Node built-ins only. No network, no account, no CoreGuard service, no import
// from the repository. This same file is copied into the reproduction bundle as
// `verify.mjs`, so the reviewer runs exactly the verifier that built the report.
//
// Usage:
//   node verify.mjs <packDir> --trust-anchor <path/outside/pack>
//     --trust-anchor-pin sha256:... --expected-manifest-sha256 sha256:...
//     --now <rfc3339Z> [--seen-decisions <file>]
//     [--witness <file> --witness-public-key <base64url>]
//
// Exit 0 = NATIVE RECORD VERIFIED (or FULLY VERIFIED with a valid witness),
//      1 = NATIVE RECORD VERIFICATION FAILED,
//      2 = REJECTED (authentic records, disallowed or replayed chain).
//
// Boundaries printed on every run: synthetic fixture; trusted time is UNVERIFIED
// without an independent signed witness; replay checking is a verifier-side set,
// not distributed consensus; a verified record proves bytes and key possession,
// not that the underlying work was correct.
import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const NATIVE_RECORD_SCHEMA = "coreguard.aer1-native-decision/1";
export const NATIVE_SIGNATURE_SCHEMA = "coreguard.aer1-native-decision.signature/1";
export const NATIVE_MANIFEST_SCHEMA = "coreguard.aer1-native-record.manifest/1";
export const NATIVE_WITNESS_SCHEMA = "coreguard.aer1-milestone3.witness/1";
export const ANCHOR_SCHEMA = "coreguard.execution-assurance.trust-anchor/1";
export const NATIVE_DECISION_VERSION = "CG-DECIDE/1";
export const NATIVE_DECISION_SCHEMA = "coreguard.decision/1";
export const NATIVE_PROVENANCE_MODULE = "packages/agent-commerce/decision.mjs";
export const NATIVE_PROVENANCE_FUNCTION = "decidePayment";
export const OUTCOME_VERIFIED = "NATIVE RECORD VERIFIED";
export const OUTCOME_FULLY_VERIFIED = "NATIVE RECORD FULLY VERIFIED";
export const OUTCOME_UNVERIFIED_TIME = "NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)";

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function digest(data) {
  return "sha256:" + sha256Hex(data);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isUtcTimestamp(value) {
  if (typeof value !== "string" || !UTC_RE.test(value)) return false;
  const d = new Date(value);
  return !Number.isNaN(d.getTime()) && d.toISOString().replace(".000Z", "Z") === value;
}

function publicKeyObject(publicB64u) {
  const raw = Buffer.from(publicB64u, "base64url");
  if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export function verifyBytes(publicB64u, bytes, signatureB64u) {
  try {
    const sig = Buffer.from(signatureB64u, "base64url");
    if (sig.length !== 64) return false;
    return cryptoVerify(null, Buffer.from(bytes), publicKeyObject(publicB64u), sig);
  } catch {
    return false;
  }
}

// CG-DECIDE/1 table, copied here so the cold verifier can prove the record's
// decision equals the real decision table without importing repository code.
// Keep in lockstep with packages/agent-commerce/decision.mjs (checked by tests).
const DECISION_TABLE = Object.freeze({
  VERIFIED: Object.freeze({ strict: "ALLOW", balanced: "ALLOW", availability: "ALLOW" }),
  VERIFICATION_FAILED: Object.freeze({ strict: "DECLINE", balanced: "DECLINE", availability: "DECLINE" }),
  UNRESOLVABLE_RECORD: Object.freeze({ strict: "HOLD", balanced: "HOLD", availability: "ALLOW_UNVERIFIED" }),
  ABSENT: Object.freeze({ strict: "ALLOW_UNVERIFIED", balanced: "ALLOW_UNVERIFIED", availability: "ALLOW_UNVERIFIED" }),
  NOT_CHECKED: Object.freeze({ strict: "ALLOW_UNVERIFIED", balanced: "ALLOW_UNVERIFIED", availability: "ALLOW_UNVERIFIED" }),
});

function decisionTableIssues(decision) {
  const issues = [];
  if (!isPlainObject(decision)) return ["decision is not an object"];
  if (decision.decisionVersion !== NATIVE_DECISION_VERSION) issues.push(`decisionVersion is ${JSON.stringify(decision.decisionVersion)}`);
  if (decision.schema !== NATIVE_DECISION_SCHEMA) issues.push(`decision schema is ${JSON.stringify(decision.schema)}`);
  const row = DECISION_TABLE[decision.outcome];
  if (!row) {
    issues.push(`unknown outcome ${JSON.stringify(decision.outcome)}`);
    return issues;
  }
  if (!Object.prototype.hasOwnProperty.call(row, decision.policy)) {
    issues.push(`unknown policy ${JSON.stringify(decision.policy)}`);
    return issues;
  }
  const expected = row[decision.policy];
  if (decision.decision !== expected) issues.push(`decision is ${JSON.stringify(decision.decision)}, CG-DECIDE/1 says ${expected}`);
  if (decision.verified !== (expected === "ALLOW")) issues.push("verified flag does not match decision");
  if (decision.unverified !== (expected === "ALLOW_UNVERIFIED")) issues.push("unverified flag does not match decision");
  if (decision.blocks !== (expected === "DECLINE" || expected === "HOLD")) issues.push("blocks flag does not match decision");
  if (decision.captureAllowed !== (expected === "ALLOW" || expected === "ALLOW_UNVERIFIED")) issues.push("captureAllowed flag does not match decision");
  if (decision.retry !== (expected === "HOLD")) issues.push("retry flag does not match decision");
  return issues;
}

function readPackDir(packDir) {
  const files = {};
  for (const name of readdirSync(packDir)) {
    const p = join(packDir, name);
    if (statSync(p).isFile()) files[name] = readFileSync(p);
  }
  return files;
}

function anchorKeyCheck(key, role, timestamp, anchor) {
  if (!key) return { ok: false, code: "KEY_UNKNOWN", detail: "key not pinned" };
  if (anchor.revoked_key_ids?.includes(key.key_id) || key.status === "revoked") return { ok: false, code: "KEY_REVOKED", detail: `key ${key.key_id} is revoked` };
  if (key.status !== "active") return { ok: false, code: "KEY_NOT_ACTIVE", detail: `key ${key.key_id} status is ${JSON.stringify(key.status)}` };
  if (key.role !== role) return { ok: false, code: "KEY_ROLE_MISMATCH", detail: `key ${key.key_id} has role ${key.role}, record needs ${role}` };
  if (timestamp && (!isUtcTimestamp(timestamp) || timestamp < key.not_before || timestamp > key.not_after)) {
    return { ok: false, code: "KEY_OUT_OF_VALIDITY", detail: `key ${key.key_id} is not valid at ${timestamp}` };
  }
  return { ok: true, code: "OK", detail: `key ${key.key_id} (${key.role}) pinned, active and in validity` };
}

function recordCore(record) {
  const { signature: _omit, ...core } = record;
  return core;
}

function verifyRecordSignature(record, anchorKeys) {
  const sig = record?.signature;
  if (!sig || typeof sig !== "object") return { ok: false, code: "SIGNATURE_MISSING", detail: "record has no signature member" };
  if (sig.alg !== "Ed25519") return { ok: false, code: "SIGNATURE_ALG", detail: `unsupported signature alg ${JSON.stringify(sig.alg)}` };
  const key = anchorKeys.get(sig.key_id);
  if (!key) return { ok: false, code: "SIGNATURE_KEY_UNKNOWN", detail: `signature key ${JSON.stringify(sig.key_id)} is not pinned in the trust anchor` };
  const ok = verifyBytes(key.public_key, Buffer.from(canonicalJson(recordCore(record)), "utf8"), sig.value);
  return { ok, code: ok ? "OK" : "SIGNATURE_INVALID", detail: ok ? `Ed25519 valid with pinned key ${sig.key_id}` : `Ed25519 signature is invalid for key ${sig.key_id}`, key };
}

function payloadOf(record) {
  return JSON.parse(Buffer.from(record.canonical_bytes, "base64").toString("utf8"));
}

function cite(record) {
  return { id: record.id, output_hash: record.output_hash };
}

function verifyRecordSelf(name, record, failures, check) {
  let ok = false;
  let detail = "";
  try {
    const raw = Buffer.from(record.canonical_bytes, "base64");
    const payload = JSON.parse(raw.toString("utf8"));
    const okHash = digest(raw) === record.output_hash;
    const okLen = raw.length === record.canonical_byte_length;
    const meta = { created_at: record.created_at, id: record.id, provenance_class: record.provenance_class, tool: record.tool };
    const okMeta = digest(Buffer.from(canonicalJson(meta), "utf8")) === record.metadata_hash;
    const okCanon = canonicalJson(payload) === raw.toString("utf8");
    const okInput = digest(Buffer.from(canonicalJson(payload.inputs), "utf8")) === record.input_hash;
    const tool = record.tool;
    const okTool = isPlainObject(tool) && ["name", "version", "scope"].every((k) => typeof tool[k] === "string" && tool[k].length > 0) && payload.tool === tool.name;
    const okEnvelope = record.receipt_schema_version === "0.4" && record.receipt_type === "execution" && record.hash_algorithm === "sha256";
    ok = okHash && okLen && okMeta && okCanon && okInput && okTool && okEnvelope;
    detail = `output_hash ${okHash ? "recomputes" : "DOES NOT recompute"}, byte length ${okLen ? "matches" : "MISMATCH"}, metadata_hash ${okMeta ? "recomputes" : "DOES NOT recompute"}, canonical payload ${okCanon ? "ok" : "NOT canonical"}, input_hash ${okInput ? "recomputes" : "DOES NOT recompute"}, envelope ${okTool && okEnvelope ? "ok" : "INVALID"}`;
  } catch (error) {
    detail = `${error?.name ?? "Error"}: ${error?.message ?? String(error)}`;
  }
  if (!check(`${name} record verifies on its own bytes`, ok, detail, "RECORD_SELF_CHECK")) {
    failures.push(`${name} record does not verify on its own bytes`);
  }
  return ok;
}

function verifyApprovalChain({ offer, acceptance, execution, handover }, failures, rejection, check) {
  verifyRecordSelf("offer", offer, failures, check);
  verifyRecordSelf("acceptance", acceptance, failures, check);
  verifyRecordSelf("execution", execution, failures, check);
  verifyRecordSelf("handover", handover, failures, check);
  if (failures.length > 0) return;

  const offerP = payloadOf(offer);
  const accP = payloadOf(acceptance);
  const exeP = payloadOf(execution);
  const pktP = payloadOf(handover);
  const offerCite = cite(offer);
  const accCite = cite(acceptance);
  const exeCite = cite(execution);

  const citedIn = accP.inputs?.offer ?? {};
  const citedOut = accP.outputs?.offer ?? {};
  if (!check("acceptance cites the offer by id and output_hash", canonicalJson(citedIn) === canonicalJson(offerCite) && canonicalJson(citedOut) === canonicalJson(offerCite), `acceptance carries ${canonicalJson(citedOut)}`, "ACCEPTANCE_CITATION")) {
    failures.push("acceptance citation does not match the offer record");
  }
  const namedTo = offerP.inputs?.to;
  const responder = accP.inputs?.responder;
  if (!check("acceptance responder is the counterparty the offer named", responder === namedTo, `offer names ${namedTo}, acceptance responder is ${responder}`, "ACCEPTANCE_RESPONDER")) {
    rejection.push(`acceptance responder ${responder} is not the counterparty the offer named (${namedTo})`);
  }
  if (accP.outputs?.verdict !== "accepted") rejection.push(`acceptance verdict is ${JSON.stringify(accP.outputs?.verdict)}, not accepted`);

  const jobId = offerP.inputs?.job_id;
  const jobs = [["acceptance", accP.outputs?.job_id], ["execution", exeP.outputs?.job_id], ["handover", pktP.inputs?.job_id], ["handover delivered", pktP.outputs?.delivered?.job_id]];
  const badJobs = jobs.filter(([, value]) => value !== jobId);
  if (!check("every record names the same job_id", badJobs.length === 0, `offer job_id ${JSON.stringify(jobId)}, differing ${JSON.stringify(Object.fromEntries(badJobs))}`, "JOB_ID_MISMATCH")) {
    rejection.push("records name different job_id values");
  }

  if (!check("execution cites the acceptance by id and output_hash", canonicalJson(exeP.inputs?.acceptance ?? {}) === canonicalJson(accCite), `execution carries ${canonicalJson(exeP.inputs?.acceptance ?? {})}`, "EXECUTION_CITATION")) {
    failures.push("execution citation does not match the acceptance record");
  }
  const allowedExecutor = accP.outputs?.executor ?? namedTo;
  if (!check("executor is the accepting counterparty", exeP.inputs?.executor === allowedExecutor, `executor ${exeP.inputs?.executor}, acceptance covers ${allowedExecutor}`, "EXECUTOR_MISMATCH")) {
    rejection.push(`executor ${exeP.inputs?.executor} is not the party the acceptance covers (${allowedExecutor})`);
  }
  const proposed = offerP.inputs?.tool_call;
  const ran = exeP.inputs?.tool_call;
  if (!check("executed tool call equals the proposed tool call (full arguments)", isPlainObject(proposed) && isPlainObject(ran) && canonicalJson(ran) === canonicalJson(proposed), `offer ${canonicalJson(proposed)}, execution ${canonicalJson(ran)}`, "TOOL_CALL_DRIFT")) {
    rejection.push("the execution is for a tool call the offer never covered");
  }
  const ranName = ran?.name;
  if (!check("execution record tool matches the executed tool name", isPlainObject(ran) && execution.tool?.name === ranName && exeP.tool === ranName, `record tool ${execution.tool?.name}, executed ${ranName}`, "TOOL_NAME_MISMATCH")) {
    failures.push("execution record tool does not match the executed tool call");
  }

  const pins = pktP.inputs ?? {};
  const okPins = canonicalJson(pins.offer ?? {}) === canonicalJson(offerCite) && canonicalJson(pins.acceptance ?? {}) === canonicalJson(accCite) && canonicalJson(pins.execution_receipt ?? {}) === canonicalJson(exeCite);
  if (!check("handover cites offer, acceptance and execution by id and output_hash", okPins, "handover citations compared with chain records", "HANDOVER_CITATION")) {
    failures.push("handover citation does not match a chain record");
  }
  const delivered = pktP.outputs?.delivered?.result;
  if (!check("handover delivered result equals the execution result", canonicalJson(delivered) === canonicalJson(exeP.outputs?.result), "delivered result compared with execution result", "HANDOVER_RESULT_DRIFT")) {
    failures.push("handover delivered result differs from the execution record");
  }
  if (!check("handover declares the chain complete", pktP.outputs?.chain === "complete", `chain is ${JSON.stringify(pktP.outputs?.chain)}`, "HANDOVER_CHAIN")) {
    failures.push("handover does not declare a complete chain");
  }
  const order = [offer.created_at, acceptance.created_at, execution.created_at, handover.created_at];
  if (!check("created_at order along the chain", JSON.stringify(order) === JSON.stringify([...order].sort()), `order ${JSON.stringify(order)}`, "CHAIN_ORDER")) {
    rejection.push("records are out of order along the chain");
  }
}

function verifyWitness(witness, expected, witnessPublicKey, failure, rejection, check) {
  if (!witness || typeof witness !== "object") return { ok: false, detail: "witness is not an object" };
  const reasons = [];
  if (witness.schema !== NATIVE_WITNESS_SCHEMA) reasons.push("witness schema mismatch");
  if (witness.decision_id !== expected.decisionId) reasons.push("witness decision id mismatch");
  if (witness.decision_hash !== expected.decisionHash) reasons.push("witness decision hash mismatch");
  if (witness.execution_id !== expected.executionId) reasons.push("witness execution id mismatch");
  if (witness.execution_hash !== expected.executionHash) reasons.push("witness execution hash mismatch");
  if (!isUtcTimestamp(witness.observed_at)) reasons.push("witness observed_at is not a valid UTC timestamp");
  if (!witnessPublicKey) reasons.push("witness public key pin is missing");
  const { signature, algorithm, ...core } = witness;
  let sigOk = false;
  if (witnessPublicKey && algorithm === "Ed25519" && typeof signature === "string") {
    sigOk = verifyBytes(witnessPublicKey, Buffer.from(canonicalJson(core), "utf8"), signature);
  }
  if (!sigOk) reasons.push("witness signature does not verify with the pinned witness key");
  if (isUtcTimestamp(witness.observed_at)) {
    if (witness.observed_at < expected.issuedAt) reasons.push("witness observed before the decision was issued");
    if (witness.observed_at > expected.expiresAt) reasons.push("witness observed after the decision expired");
    if (witness.observed_at < expected.executedAt) reasons.push("witness observed before the execution record");
    if (witness.observed_at > expected.now) reasons.push("witness observed after the evaluation time");
  }
  const ok = reasons.length === 0;
  if (!ok) {
    check("independent witness verifies and lies inside the authorization window", false, reasons.join("; "), "WITNESS_INVALID");
    failure("WITNESS_INVALID", reasons.join("; "));
  } else {
    check("independent witness verifies and lies inside the authorization window", true, `observed_at ${witness.observed_at} inside ${expected.issuedAt}..${expected.expiresAt}`);
  }
  return { ok, detail: ok ? `witness observed_at ${witness.observed_at}` : reasons.join("; ") };
}

/**
 * Verify one native-record bundle.
 * opts: { packDir, anchorPath, anchorPin, manifestPin, now, seenDecisions, witness, witnessPublicKey }
 * Returns { outcome, exitCode, checks, failures, rejection, axes, trustedTime, replay }.
 */
export function verifyNativeBundle(opts = {}) {
  const checks = [];
  const failures = [];
  const rejection = [];
  const check = (name, ok, detail, code = "OK") => {
    checks.push({ name, ok: Boolean(ok), detail, code: ok ? "OK" : code });
    return Boolean(ok);
  };
  const fail = (code, message) => failures.push({ code, message });
  const reject = (name, detail, code, message) => {
    checks.push({ name, ok: false, rejected: true, detail, code });
    rejection.push(message);
  };
  const axes = {
    Binding: { result: "FAILED", detail: "not evaluated" },
    Attribution: { result: "FAILED", detail: "not evaluated" },
    Temporal: { result: "UNVERIFIED", detail: "no independent witness supplied; plain timestamps are not a trusted clock" },
  };
  let trustedTime = "UNVERIFIED";
  let replay = { state: "NOT_CHECKED", detail: "no verifier-owned consumed-decision set supplied" };

  const { packDir, anchorPath, anchorPin, manifestPin, now, seenDecisions, witness = null, witnessPublicKey = null } = opts;

  if (!anchorPin || !/^sha256:[0-9a-f]{64}$/.test(anchorPin)) {
    check("trust anchor pin supplied out of band", false, "missing or malformed --trust-anchor-pin sha256:...", "ANCHOR_PIN_REQUIRED");
    fail("ANCHOR_PIN_REQUIRED", "trust anchor pin is required");
  }
  if (!manifestPin || !/^sha256:[0-9a-f]{64}$/.test(manifestPin)) {
    check("pack manifest pin supplied out of band", false, "missing or malformed --expected-manifest-sha256 sha256:...", "MANIFEST_PIN_REQUIRED");
    fail("MANIFEST_PIN_REQUIRED", "manifest pin is required");
  }
  if (!isUtcTimestamp(now)) {
    check("evaluation time is a valid UTC timestamp", false, `invalid --now ${JSON.stringify(now)}`, "INVALID_EVALUATION_TIME");
    fail("INVALID_EVALUATION_TIME", "evaluation time is required and must be a valid RFC 3339 UTC timestamp");
  }

  // Anchor: external path, pinned bytes, well formed.
  let anchor = null;
  if (!anchorPath) {
    check("external trust anchor supplied", false, "missing --trust-anchor <path>", "ANCHOR_REQUIRED");
    fail("ANCHOR_REQUIRED", "trust anchor path is required");
  } else {
    const packAbs = resolve(packDir);
    const anchorAbs = resolve(anchorPath);
    const rel = relative(packAbs, anchorAbs);
    const insidePack = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(sep + ".."));
    if (!check("trust anchor is stored outside the evidence pack", !insidePack, `anchor ${anchorAbs} ${insidePack ? "is INSIDE" : "is outside"} pack ${packAbs}`, "ANCHOR_INSIDE_PACK")) {
      fail("ANCHOR_INSIDE_PACK", "trust anchor must not be read from inside the evidence pack");
    }
    let anchorBytesRead = null;
    try {
      anchorBytesRead = readFileSync(anchorPath);
    } catch (error) {
      check("trust anchor file loads", false, `${error?.code ?? "Error"}: ${error?.message ?? error}`, "ANCHOR_MISSING");
      fail("ANCHOR_MISSING", "trust anchor file cannot be read");
    }
    if (anchorBytesRead) {
      const actualPin = digest(anchorBytesRead);
      if (anchorPin && /^sha256:[0-9a-f]{64}$/.test(anchorPin) && actualPin !== anchorPin) {
        check("trust anchor bytes match the out-of-band pin", false, `expected ${anchorPin}, actual ${actualPin}`, "ANCHOR_PIN_MISMATCH");
        fail("ANCHOR_PIN_MISMATCH", "trust anchor bytes do not match the supplied pin");
      } else if (anchorPin) {
        check("trust anchor bytes match the out-of-band pin", true, actualPin);
      }
      try {
        anchor = JSON.parse(anchorBytesRead.toString("utf8"));
        if (anchor?.schema !== ANCHOR_SCHEMA || !Array.isArray(anchor.keys)) throw new Error(`unexpected anchor schema ${JSON.stringify(anchor?.schema)}`);
        if (anchor.revoked_key_ids !== undefined && !Array.isArray(anchor.revoked_key_ids)) throw new Error("revoked_key_ids must be an array");
      } catch (error) {
        check("trust anchor parses", false, error.message, "ANCHOR_MALFORMED");
        fail("ANCHOR_MALFORMED", "trust anchor is malformed");
        anchor = null;
      }
    }
  }

  const anchorKeys = new Map();
  if (anchor) {
    let keysOk = true;
    for (const key of anchor.keys) {
      if (!isPlainObject(key) || typeof key.key_id !== "string" || typeof key.public_key !== "string" || typeof key.role !== "string" || key.algorithm !== "Ed25519") {
        keysOk = false;
        break;
      }
      try {
        publicKeyObject(key.public_key);
      } catch {
        keysOk = false;
        break;
      }
      if (anchorKeys.has(key.key_id)) {
        keysOk = false;
        break;
      }
      anchorKeys.set(key.key_id, key);
    }
    if (!check("trust anchor keys are well formed and unique", keysOk, keysOk ? `${anchorKeys.size} Ed25519 keys pinned` : "malformed or duplicate key entry", "ANCHOR_KEYS_INVALID")) {
      fail("ANCHOR_KEYS_INVALID", "trust anchor keys are malformed or duplicate");
    }
  }

  // Pack files and the out-of-band manifest pin.
  let packFiles = null;
  try {
    packFiles = readPackDir(packDir);
  } catch (error) {
    check("evidence pack loads", false, `${error?.code ?? "Error"}`, "PACK_MISSING");
    fail("PACK_MISSING", "evidence pack directory cannot be read");
  }
  if (packFiles) {
    const manifestBytes = packFiles["manifest.json"];
    if (!manifestBytes) {
      check("pack manifest present", false, "manifest.json is missing", "MANIFEST_MISSING");
      fail("MANIFEST_MISSING", "manifest.json is missing from the pack");
    } else {
      const actualManifestPin = digest(manifestBytes);
      if (manifestPin && /^sha256:[0-9a-f]{64}$/.test(manifestPin)) {
        if (actualManifestPin !== manifestPin) {
          check("pack manifest bytes match the out-of-band pin", false, `expected ${manifestPin}, actual ${actualManifestPin}`, "MANIFEST_PIN_MISMATCH");
          fail("MANIFEST_PIN_MISMATCH", "manifest.json bytes do not match the supplied pin");
        } else {
          check("pack manifest bytes match the out-of-band pin", true, actualManifestPin);
        }
      }
      let manifest = null;
      try {
        manifest = JSON.parse(manifestBytes.toString("utf8"));
        if (manifest?.schema !== NATIVE_MANIFEST_SCHEMA || !manifest.files || typeof manifest.files !== "object") throw new Error("unexpected manifest schema");
      } catch (error) {
        check("pack manifest parses", false, error.message, "MANIFEST_MALFORMED");
        fail("MANIFEST_MALFORMED", "manifest.json is malformed");
      }
      if (manifest) {
        const listed = Object.keys(manifest.files).sort();
        const actual = Object.keys(packFiles).filter((n) => n !== "manifest.json").sort();
        const sameSet = JSON.stringify(listed) === JSON.stringify(actual);
        if (!check("manifest lists exactly the pack files and not itself", sameSet && !("manifest.json" in manifest.files), sameSet ? `${listed.length} files listed, no extras` : `listed ${JSON.stringify(listed)}, present ${JSON.stringify(actual)}`, "MANIFEST_FILE_SET_MISMATCH")) {
          fail("MANIFEST_FILE_SET_MISMATCH", "manifest file set does not match the pack contents");
        }
        let entriesOk = true;
        let firstBad = "";
        for (const [name, entry] of Object.entries(manifest.files)) {
          const bytes = packFiles[name];
          if (!bytes || !entry || entry.sha256 !== digest(bytes) || entry.bytes !== bytes.length) {
            entriesOk = false;
            if (!firstBad) firstBad = name;
          }
        }
        if (!check("every pack file matches its manifest hash and length", entriesOk, entriesOk ? "all entries recompute" : `mismatch at ${firstBad}`, "FILE_HASH_MISMATCH")) {
          fail("FILE_HASH_MISMATCH", `file hash or length mismatch${firstBad ? ` at ${firstBad}` : ""}`);
        }
      }
    }
  }

  const required = ["native_decision.json", "native_decision.signature.json", "offer.json", "acceptance.json", "execution.json", "handover.json", "scope.json"];
  const loaded = {};
  if (packFiles) {
    for (const name of required) {
      if (!packFiles[name]) {
        check(`required pack file ${name}`, false, "missing", "REQUIRED_FILE_MISSING");
        fail("REQUIRED_FILE_MISSING", `${name} is missing from the pack`);
        continue;
      }
      try {
        loaded[name] = JSON.parse(packFiles[name].toString("utf8"));
      } catch (error) {
        check(`required pack file ${name} parses`, false, error.message, "FILE_MALFORMED");
        fail("FILE_MALFORMED", `${name} is not valid JSON`);
      }
    }
  }

  if (failures.length > 0 || !anchor || !packFiles || required.some((n) => !loaded[n])) return finish();

  const {
    "native_decision.json": nativeRecord,
    "native_decision.signature.json": nativeSignature,
    "offer.json": offer,
    "acceptance.json": acceptance,
    "execution.json": execution,
    "handover.json": handover,
    "scope.json": scope,
  } = loaded;
  const nativeBytes = packFiles["native_decision.json"];
  const nativeHash = digest(nativeBytes);
  const decision = nativeRecord?.decision;
  const toolCall = nativeRecord?.tool_call;

  // 1. Exact bytes and native provenance.
  const canonical = canonicalJson(nativeRecord) === nativeBytes.toString("utf8");
  check("native_decision.json bytes are canonical and unmodified", canonical, canonical ? `canonical bytes ${nativeBytes.length} bytes, ${nativeHash}` : "bytes differ from canonical JSON", "NATIVE_BYTES_NONCANONICAL");
  if (!canonical) fail("NATIVE_BYTES_NONCANONICAL", "native decision bytes are not the canonical form of the record");
  const schemaOk = nativeRecord?.schema === NATIVE_RECORD_SCHEMA && nativeRecord?.kind === "native_decision" && typeof nativeRecord?.id === "string" && typeof nativeRecord?.issuer === "string";
  if (!check("native decision record has the AER-1 native schema", schemaOk, schemaOk ? `schema ${nativeRecord.schema}, issuer ${nativeRecord.issuer}` : "unexpected schema or fields", "NATIVE_SCHEMA")) {
    fail("NATIVE_SCHEMA", "native_decision.json is not an AER-1 native decision record");
  }
  const provenance = nativeRecord?.provenance ?? {};
  const provenanceOk = provenance.module === NATIVE_PROVENANCE_MODULE && provenance.function === NATIVE_PROVENANCE_FUNCTION && provenance.decision_version === NATIVE_DECISION_VERSION && provenance.decision_schema === NATIVE_DECISION_SCHEMA;
  if (!check("record names the CoreGuard decision path that produced it", provenanceOk, provenanceOk ? `${provenance.module} · ${provenance.function} · ${provenance.decision_version}` : `unexpected provenance ${JSON.stringify(provenance)}`, "NATIVE_PROVENANCE")) {
    fail("NATIVE_PROVENANCE", "record provenance does not name the CG-DECIDE/1 path");
  }

  // 2. Decision equals the real CG-DECIDE/1 table output; only ALLOW may execute.
  const tableIssues = decisionTableIssues(decision);
  if (!check("decision equals the CG-DECIDE/1 table output for its outcome and policy", tableIssues.length === 0, tableIssues.length === 0 ? `outcome ${decision.outcome}, policy ${decision.policy}, decision ${decision.decision}` : tableIssues.join("; "), "NATIVE_DECISION_TABLE")) {
    fail("NATIVE_DECISION_TABLE", "decision does not match the CG-DECIDE/1 table");
  }

  // 3. Signature attribution over the exact bytes, pinned key, anchor state.
  const sig = nativeSignature ?? {};
  const sigSchemaOk = sig.schema === NATIVE_SIGNATURE_SCHEMA && sig.alg === "Ed25519" && typeof sig.key_id === "string" && typeof sig.signature === "string";
  if (!check("native decision signature record is well formed", sigSchemaOk, sigSchemaOk ? `key ${sig.key_id}` : "unexpected signature record", "NATIVE_SIGNATURE_SCHEMA")) {
    fail("NATIVE_SIGNATURE_SCHEMA", "native decision signature record is malformed");
  }
  if (sig.signed_bytes_sha256 !== nativeHash || sig.bytes !== nativeBytes.length) {
    check("signature covers the exact decision byte length and SHA-256", false, `signature says ${sig.bytes} bytes ${sig.signed_bytes_sha256}, record is ${nativeBytes.length} bytes ${nativeHash}`, "NATIVE_SIGNATURE_BYTES");
    fail("NATIVE_SIGNATURE_BYTES", "signature byte length or hash does not match native_decision.json");
  } else {
    check("signature covers the exact decision byte length and SHA-256", true, `${nativeBytes.length} bytes ${nativeHash}`);
  }
  const issuerKey = anchorKeys.get(sig.key_id);
  const sigValid = Boolean(issuerKey && sigSchemaOk && verifyBytes(issuerKey.public_key, nativeBytes, sig.signature));
  if (!check("native decision signature verifies over the exact bytes with a pinned key", sigValid, sigValid ? `Ed25519 valid with pinned key ${sig.key_id}` : `signature does not verify for pinned key ${JSON.stringify(sig.key_id)}`, sigValid ? "OK" : "NATIVE_SIGNATURE_INVALID")) {
    fail("NATIVE_SIGNATURE_INVALID", "native decision signature does not verify over the exact bytes");
  }
  const issuerState = anchorKeyCheck(issuerKey, "issuer", nativeRecord?.created_at, anchor);
  if (!check("native decision signer is an active, non-revoked issuer key in validity", issuerState.ok, issuerState.detail, issuerState.code)) {
    fail(issuerState.code, "native decision signer is not an allowed issuer key");
  }
  axes.Attribution = failures.length === 0
    ? { result: "VERIFIED", detail: `exact decision bytes signed by pinned issuer key ${sig.key_id}` }
    : { result: "FAILED", detail: failures[0].message };

  // 4. Four signed AER-1 chain records and their attribution.
  const signedRecords = [
    ["offer", offer, "issuer"],
    ["acceptance", acceptance, "executor"],
    ["execution", execution, "executor"],
    ["handover", handover, "executor"],
  ];
  for (const [label, record, role] of signedRecords) {
    const verdict = verifyRecordSignature(record, anchorKeys);
    if (!check(`${label} signature verifies with a pinned key`, verdict.ok, verdict.detail, verdict.code)) {
      fail(verdict.code, `${label} signature check failed`);
      continue;
    }
    const state = anchorKeyCheck(verdict.key, role, record.created_at, anchor);
    if (!check(`${label} signer is an active, non-revoked ${role} key`, state.ok, state.detail, state.code)) {
      fail(state.code, `${label} signer is not an allowed ${role} key`);
    }
  }
  if (failures.length === 0) verifyApprovalChain({ offer, acceptance, execution, handover }, failures, rejection, check);

  // 5. Decision binding into offer, execution and handover; full tool-call arguments.
  const recordId = nativeRecord?.id;
  const nonce = nativeRecord?.nonce;
  const expiresAt = nativeRecord?.expires_at;
  const toolCallHash = isPlainObject(toolCall) ? digest(Buffer.from(canonicalJson(toolCall), "utf8")) : null;
  const expectedRef = { id: recordId, output_hash: nativeHash, nonce, expires_at: expiresAt, tool_call_hash: toolCallHash };
  const offerP = payloadOf(offer);
  const exeP = payloadOf(execution);
  const pktP = payloadOf(handover);
  const offerRefOk = canonicalJson(offerP.inputs?.decision ?? {}) === canonicalJson(expectedRef) && canonicalJson(offerP.inputs?.tool_call) === canonicalJson(toolCall);
  if (offerRefOk) check("offer commits the decision id, exact hash, nonce, expiry and full tool_call arguments", true, `decision ${recordId}, tool_call_hash ${toolCallHash}`);
  else reject("offer commits the decision id, exact hash, nonce, expiry and full tool_call arguments", `offer carries decision ${canonicalJson(offerP.inputs?.decision ?? {})} and tool_call ${canonicalJson(offerP.inputs?.tool_call)}`, "OFFER_DECISION_MISMATCH", "offer does not commit the exact native decision");
  const exeRefOk = canonicalJson(exeP.inputs?.decision ?? {}) === canonicalJson(expectedRef) && canonicalJson(exeP.inputs?.tool_call) === canonicalJson(toolCall);
  if (exeRefOk) check("execution names the same decision, nonce and full tool_call arguments", true, "execution bound to the native decision");
  else reject("execution names the same decision, nonce and full tool_call arguments", `execution carries decision ${canonicalJson(exeP.inputs?.decision ?? {})} and tool_call ${canonicalJson(exeP.inputs?.tool_call)}`, "EXECUTION_DECISION_MISMATCH", "execution is not the exact native decision-covered tool call");
  const pktRef = pktP.inputs?.decision ?? {};
  const pktRefOk = pktRef.id === recordId && pktRef.output_hash === nativeHash;
  if (pktRefOk) check("handover cites the same decision id and exact hash", true, "handover decision citation matches");
  else reject("handover cites the same decision id and exact hash", `handover cites ${canonicalJson(pktRef)}`, "HANDOVER_DECISION_MISMATCH", "handover does not cite the native decision");
  const scopeOk = scope?.decision_id === recordId && scope?.decision_hash === nativeHash && scope?.nonce === nonce;
  if (!check("scope note names the same decision, hash and nonce", scopeOk, scopeOk ? "scope note matches" : "scope note disagrees with the decision", "SCOPE_MISMATCH")) {
    fail("SCOPE_MISMATCH", "scope.json does not match the decision");
  }
  if (decision && decision.decision !== "ALLOW") {
    reject("native decision allows execution", `decision is ${decision.decision}`, "DECISION_NOT_ALLOW", `native decision ${decision.decision} does not permit execution`);
  }
  axes.Binding = failures.length === 0 && rejection.length === 0
    ? { result: "VERIFIED", detail: `full chain and full tool-call arguments bound to decision ${recordId}` }
    : { result: "FAILED", detail: rejection[0] ?? failures[0]?.message ?? "binding failed" };

  // 6. Time: record ordering and window are consistency checks only. Trusted
  // time stays UNVERIFIED unless an independent pinned witness verifies.
  const nowMs = Date.parse(now);
  const issuedMs = Date.parse(nativeRecord?.created_at);
  const expiresMs = Date.parse(expiresAt);
  const windowOk = isUtcTimestamp(nativeRecord?.created_at) && isUtcTimestamp(expiresAt) && expiresMs > issuedMs;
  if (!check("decision issue and expiry timestamps have valid UTC form", windowOk, windowOk ? `${nativeRecord.created_at}..${expiresAt}` : "invalid issue/expiry timestamps", "DECISION_WINDOW")) {
    fail("DECISION_WINDOW", "decision issue or expiry timestamp is invalid");
  }
  let timesValid = true;
  for (const [label, ts] of [["offer", offer.created_at], ["acceptance", acceptance.created_at], ["execution", execution.created_at], ["handover", handover.created_at]]) {
    if (!isUtcTimestamp(ts)) {
      timesValid = false;
      check(`${label} created_at has valid UTC form`, false, `invalid timestamp ${JSON.stringify(ts)}`, "INVALID_TIMESTAMP");
    }
  }
  if (!timesValid) fail("INVALID_TIMESTAMP", "one or more record timestamps are not valid UTC timestamps");
  else check("every record timestamp has valid UTC form", true, "all record times are RFC 3339 UTC (consistency only, not a trusted clock)");
  if (windowOk && isUtcTimestamp(now)) {
    if (nowMs < issuedMs) reject("evaluation time is within the decision window", `evaluation time ${now} precedes issue ${nativeRecord.created_at}`, "EVALUATION_BEFORE_ISSUE", "evaluation time precedes the decision issue time");
    if (nowMs > expiresMs) reject("evaluation time is within the decision window", `evaluation time ${now} is after expiry ${expiresAt}`, "DECISION_EXPIRED", "decision expired before the evaluation time");
    if (isUtcTimestamp(offer.created_at) && offer.created_at < nativeRecord.created_at) rejection.push("offer predates the decision issue time");
    if (isUtcTimestamp(execution.created_at) && execution.created_at < nativeRecord.created_at) rejection.push("execution predates the decision issue time");
    if (isUtcTimestamp(execution.created_at) && execution.created_at > expiresAt) rejection.push("execution occurred after the decision expired");
    if (isUtcTimestamp(acceptance.created_at) && acceptance.created_at > expiresAt) rejection.push("acceptance occurred after the decision expired");
    if (isUtcTimestamp(handover.created_at) && handover.created_at > expiresAt) rejection.push("handover occurred after the decision expired");
    for (const [label, ts] of [["offer", offer.created_at], ["acceptance", acceptance.created_at], ["execution", execution.created_at], ["handover", handover.created_at]]) {
      if (isUtcTimestamp(ts) && ts > now) rejection.push(`${label} created_at is in the future relative to the evaluation time`);
    }
  }

  if (!witness) {
    axes.Temporal = { result: "UNVERIFIED", detail: "no independent witness record supplied; plain timestamps are not a trusted clock" };
    trustedTime = "UNVERIFIED";
  } else {
    const w = verifyWitness(witness, {
      decisionId: recordId,
      decisionHash: nativeHash,
      executionId: execution.id,
      executionHash: execution.output_hash,
      issuedAt: nativeRecord.created_at,
      expiresAt,
      executedAt: execution.created_at,
      now,
    }, witnessPublicKey, fail, rejection, check);
    if (w.ok) {
      axes.Temporal = { result: "VERIFIED", detail: w.detail };
      trustedTime = "VERIFIED_BY_WITNESS";
    } else {
      axes.Temporal = { result: "FAILED", detail: w.detail };
      trustedTime = "FAILED";
      rejection.push(`independent witness failed: ${w.detail}`);
    }
  }

  // 7. Replay: verifier-owned consumed set keyed by decision id, nonce or record hash.
  if (seenDecisions) {
    try {
      const seen = JSON.parse(readFileSync(seenDecisions, "utf8").replace(/^\uFEFF/, ""));
      if (!Array.isArray(seen?.consumed)) throw new Error("consumed is not an array");
      const hit = seen.consumed.find((entry) => entry && (entry.decision_id === recordId || entry.nonce === nonce || entry.decision_hash === nativeHash));
      if (hit) {
        replay = { state: "CONSUMED", detail: "decision id, nonce or record hash appears in the verifier-owned consumed set" };
        check("decision record is not already consumed", false, replay.detail, "REPLAY");
        rejection.push("decision already consumed (replay); one decision covers one execution");
      } else {
        replay = { state: "NOT_CONSUMED", detail: `${seen.consumed.length} consumed entries checked` };
        check("decision record is not already consumed", true, replay.detail);
      }
    } catch (error) {
      replay = { state: "ERROR", detail: error.message };
      check("consumed-decision set parses", false, `cannot read ${seenDecisions}: ${error.message}`, "SEEN_SET_INVALID");
      fail("SEEN_SET_INVALID", "consumed-decision set is unreadable or malformed");
    }
  }

  return finish();

  function finish() {
    if (failures.length > 0) {
      return { outcome: "NATIVE RECORD VERIFICATION FAILED", exitCode: 1, checks, failures, rejection, axes, trustedTime, replay };
    }
    if (rejection.length > 0) {
      return { outcome: `REJECTED: ${rejection[0]}`, exitCode: 2, checks, failures, rejection, axes, trustedTime, replay };
    }
    const outcome = axes.Temporal.result === "VERIFIED" ? OUTCOME_FULLY_VERIFIED : OUTCOME_UNVERIFIED_TIME;
    return { outcome, exitCode: 0, checks, failures, rejection, axes, trustedTime, replay };
  }
}

export function parseVerifyArgs(argv) {
  const out = { packDir: null, anchorPath: null, anchorPin: null, manifestPin: null, now: null, seenDecisions: null, witnessPath: null, witnessPublicKey: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--trust-anchor") out.anchorPath = next();
    else if (a === "--trust-anchor-pin") out.anchorPin = next();
    else if (a === "--expected-manifest-sha256") out.manifestPin = next();
    else if (a === "--now") out.now = next();
    else if (a === "--seen-decisions") out.seenDecisions = next();
    else if (a === "--witness") out.witnessPath = next();
    else if (a === "--witness-public-key") out.witnessPublicKey = next();
    else if (a.startsWith("--")) throw new Error(`unknown argument ${a}`);
    else if (out.packDir === null) out.packDir = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!out.packDir) throw new Error("pack directory argument is required");
  return out;
}

export function printVerdict(result) {
  for (const check of result.checks) {
    console.log(`[${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
  }
  for (const failure of result.failures) {
    if (!result.checks.some((c) => !c.ok && c.code === failure.code)) console.log(`[FAIL] ${failure.code}: ${failure.message}`);
  }
  console.log("");
  console.log(`AXES: Binding=${result.axes.Binding.result}, Attribution=${result.axes.Attribution.result}, Temporal=${result.axes.Temporal.result}`);
  console.log(`TRUSTED TIME: ${result.trustedTime}`);
  console.log(`REPLAY: ${result.replay.state} — ${result.replay.detail}`);
  console.log("");
  console.log("NOT PROVEN by this record, stated plainly:");
  console.log("- It proves exact bytes, key possession and one covered chain; it does not prove the work was correct or the policy was fair.");
  console.log("- Trusted time is UNVERIFIED unless an independent pinned witness verifies inside the authorization window.");
  console.log("- Plain record timestamps are consistency checks only; they are not a trusted clock.");
  console.log("- Replay checking is a verifier-owned consumed set or local claim, not distributed consensus.");
  console.log("- Synthetic fixtures and test keys only; this is not a production authorization service.");
  console.log("");
  console.log(`OUTCOME: ${result.outcome}`);
  return result.exitCode;
}

function main(argv) {
  let args;
  try {
    args = parseVerifyArgs(argv);
  } catch (error) {
    console.log(`[FAIL] arguments: ${error.message}`);
    console.log("OUTCOME: NATIVE RECORD VERIFICATION FAILED");
    return 1;
  }
  let witness = null;
  if (args.witnessPath) {
    try {
      witness = JSON.parse(readFileSync(args.witnessPath, "utf8"));
    } catch (error) {
      console.log(`[FAIL] witness file: ${error.message}`);
      console.log("OUTCOME: NATIVE RECORD VERIFICATION FAILED");
      return 1;
    }
  }
  const result = verifyNativeBundle({
    packDir: args.packDir,
    anchorPath: args.anchorPath,
    anchorPin: args.anchorPin,
    manifestPin: args.manifestPin,
    now: args.now,
    seenDecisions: args.seenDecisions,
    witness,
    witnessPublicKey: args.witnessPublicKey,
  });
  return printVerdict(result);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
