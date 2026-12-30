// CoreGuard Execution Assurance — reference library (synthetic fixtures only).
//
// Closes the reference-layer gap between a CoreGuard authorization decision
// and an AER-1 execution receipt:
//   - the decision record is emitted by the CoreGuard emitter and signed by an
//     issuer key pinned in an EXTERNAL trust anchor;
//   - offer, acceptance, execution and handover packet are Ed25519-signed and
//     verified through the hardened AER-1 approval-binding chain;
//   - the verifier requires an out-of-band anchor pin and manifest pin, an
//     explicit evaluation time, and an optional consumed-decision set;
//   - HOLD, expiry, future timestamps, replay and identity/role mistakes are
//     rejected or failed, never verified.
//
// Not a production authorization service, not an audit, not a payment system.
// No network, no account, Node built-ins only.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { canonicalJson, cite, digest, makeRecord, payloadOf, verifyChain } from "../aer1-approval-binding/chain.mjs";
import { decide } from "../aer1-decision-binding/emit.mjs";

export const ASSURANCE_SCHEMA = "coreguard.execution-assurance.bundle/1";
export const ANCHOR_SCHEMA = "coreguard.execution-assurance.trust-anchor/1";
export const MANIFEST_SCHEMA = "coreguard.execution-assurance.manifest/1";
export const ATTESTATION_SCHEMA = "coreguard.execution-assurance.decision-attestation/1";
export const EVAL_NOW = "2026-12-29T00:30:00Z";
export const EXPIRES_AT = "2026-12-29T01:00:00Z";
export const NONCE = "nonce-ea-synthetic-0001";

const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// Synthetic fixture seeds. They are public constants and protect nothing.
export const SYNTHETIC_SEEDS = Object.freeze({
  issuer: "c0".repeat(32),
  executor: "e1".repeat(32),
});

export function isUtcTimestamp(value) {
  if (typeof value !== "string" || !UTC_RE.test(value)) return false;
  const d = new Date(value);
  return !Number.isNaN(d.getTime()) && d.toISOString().replace(".000Z", "Z") === value;
}

export function b64u(buf) {
  return Buffer.from(buf).toString("base64url");
}

export function keypairFromSeed(seedHex) {
  const seed = Buffer.from(seedHex, "hex");
  if (seed.length !== 32) throw new Error("seed must be 32 bytes");
  const keyObj = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey(keyObj);
  const spki = publicKey.export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32);
  return { privateKey: keyObj, publicKeyB64u: b64u(raw), keyIdHint: "sha256:" + createHash("sha256").update(raw).digest("hex").slice(0, 16) };
}

function publicKeyObject(publicB64u) {
  const raw = Buffer.from(publicB64u, "base64url");
  if (raw.length !== 32) throw new Error("Ed25519 public key must be 32 bytes");
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

export function signBytes(privateKey, bytes) {
  return sign(null, Buffer.from(bytes), privateKey).toString("base64url");
}

export function verifyBytes(publicB64u, bytes, signatureB64u) {
  try {
    const sig = Buffer.from(signatureB64u, "base64url");
    if (sig.length !== 64) return false;
    return verify(null, Buffer.from(bytes), publicKeyObject(publicB64u), sig);
  } catch {
    return false;
  }
}

export function sha256FileBytes(bytes) {
  return digest(bytes);
}

function recordCore(record) {
  const { signature: _omit, ...core } = record;
  return core;
}

export function signRecord(record, privateKey, keyId) {
  const value = signBytes(privateKey, canonicalJson(recordCore(record)));
  return { ...record, signature: { alg: "Ed25519", key_id: keyId, value } };
}

export function verifyRecordSignature(record, anchorKeys) {
  const sig = record?.signature;
  if (!sig || typeof sig !== "object") return { ok: false, code: "SIGNATURE_MISSING", detail: "record has no signature member" };
  if (sig.alg !== "Ed25519") return { ok: false, code: "SIGNATURE_ALG", detail: `unsupported signature alg ${JSON.stringify(sig.alg)}` };
  const key = anchorKeys.get(sig.key_id);
  if (!key) return { ok: false, code: "SIGNATURE_KEY_UNKNOWN", detail: `signature key ${JSON.stringify(sig.key_id)} is not pinned in the trust anchor` };
  const ok = verifyBytes(key.public_key, canonicalJson(recordCore(record)), sig.value);
  return { ok, code: ok ? "OK" : "SIGNATURE_INVALID", detail: ok ? `Ed25519 valid with pinned key ${sig.key_id}` : `Ed25519 signature is invalid for key ${sig.key_id}`, key };
}

function anchorKeyCheck(key, role, timestamp, anchor) {
  if (!key) return { ok: false, code: "KEY_UNKNOWN", detail: "key not pinned" };
  if (anchor.revoked_key_ids?.includes(key.key_id) || key.status === "revoked") return { ok: false, code: "KEY_REVOKED", detail: `key ${key.key_id} is revoked` };
  if (key.status !== "active") return { ok: false, code: "KEY_NOT_ACTIVE", detail: `key ${key.key_id} status is ${JSON.stringify(key.status)}` };
  const needRole = role === "handover" ? "executor" : role;
  if (key.role !== needRole) return { ok: false, code: "KEY_ROLE_MISMATCH", detail: `key ${key.key_id} has role ${key.role}, record needs ${needRole}` };
  if (timestamp && (!isUtcTimestamp(timestamp) || timestamp < key.not_before || timestamp > key.not_after)) {
    return { ok: false, code: "KEY_OUT_OF_VALIDITY", detail: `key ${key.key_id} is not valid at ${timestamp}` };
  }
  return { ok: true, code: "OK", detail: `key ${key.key_id} (${key.role}) pinned, active and in validity` };
}

export function defaultAnchor(overrides = {}) {
  const issuer = keypairFromSeed(SYNTHETIC_SEEDS.issuer);
  const executor = keypairFromSeed(SYNTHETIC_SEEDS.executor);
  return {
    schema: ANCHOR_SCHEMA,
    anchor_id: "ea-anchor-synthetic-1",
    statement: "Synthetic fixture trust anchor for offline reproduction. Not a production trust root.",
    issued_at: "2026-12-20T00:00:00Z",
    keys: [
      { key_id: "cg-issuer-1", role: "issuer", algorithm: "Ed25519", public_key: issuer.publicKeyB64u, status: "active", not_before: "2026-12-20T00:00:00Z", not_after: "2027-01-31T00:00:00Z" },
      { key_id: "zg-executor-1", role: "executor", algorithm: "Ed25519", public_key: executor.publicKeyB64u, status: "active", not_before: "2026-12-20T00:00:00Z", not_after: "2027-01-31T00:00:00Z" },
    ],
    revoked_key_ids: [],
    ...overrides,
  };
}

export function anchorBytes(anchor) {
  return Buffer.from(JSON.stringify(anchor, null, 2) + "\n", "utf8");
}

export function buildManifest(files) {
  const map = {};
  for (const name of Object.keys(files).sort()) {
    if (name === "manifest.json") continue;
    const bytes = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(files[name]);
    map[name] = { sha256: digest(bytes), bytes: bytes.length };
  }
  const manifest = {
    schema: MANIFEST_SCHEMA,
    profile: "CoreGuard Execution Assurance reference v1 (synthetic fixtures)",
    canonicalization: "SHA-256 over raw file bytes; canonical JSON is sorted-key compact UTF-8",
    trust_anchor: "supplied out of band: --trust-anchor <path> --trust-anchor-pin <sha256:...>; the anchor is never read from this pack",
    files: map,
  };
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

export function sealBundle(packFiles) {
  const manifest = buildManifest(packFiles);
  packFiles["manifest.json"] = manifest;
  return { manifest, manifestPin: digest(manifest) };
}

export function writePack(dir, packFiles) {
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(packFiles)) writeFileSync(join(dir, name), bytes);
}

/**
 * Build a complete synthetic execution-assurance bundle in memory.
 * Returns { packFiles, anchor, anchorBytes, pins, records, keys, times }.
 */
export function buildAssuranceBundle(options = {}) {
  const {
    decisionRequest = {},
    verdict: verdictOverride = null,
    expiresAt = EXPIRES_AT,
    issuedAt = "2026-12-29T00:00:00Z",
    offerAt = "2026-12-29T00:10:00Z",
    acceptAt = "2026-12-29T00:11:00Z",
    execAt = "2026-12-29T00:12:00Z",
    packetAt = "2026-12-29T00:13:00Z",
    nonce = NONCE,
    jobId = "job-execution-assurance-1",
    recordIdBase = 30000000,
    result = { symbol: "BTC", price_usd: "48229.65", currency: "USD" },
    anchor = defaultAnchor(),
    anchorOverrides = null,
    fixedKeys = null,
  } = options;

  const decisionReq = { ...decisionRequest };
  if (verdictOverride !== null) decisionReq.verdict = verdictOverride;
  if (!decisionReq.created_at) decisionReq.created_at = issuedAt;
  const { decision, bytes: decisionBytes, outputHash: decisionHash } = decide(decisionReq);
  const issuer = fixedKeys?.issuer ?? keypairFromSeed(SYNTHETIC_SEEDS.issuer);
  const executor = fixedKeys?.executor ?? keypairFromSeed(SYNTHETIC_SEEDS.executor);
  const theAnchor = anchorOverrides ? { ...anchor, ...anchorOverrides } : anchor;

  const attestationCore = {
    schema: ATTESTATION_SCHEMA,
    decision_id: decision.id,
    decision_hash: decisionHash,
    issued_at: issuedAt,
    expires_at: expiresAt,
    verdict: decision.verdict,
    tool_call: decision.tool_call,
    nonce,
    signing_key_id: "cg-issuer-1",
  };
  const attestation = {
    ...attestationCore,
    signature: { alg: "Ed25519", key_id: "cg-issuer-1", value: signBytes(issuer.privateKey, canonicalJson(attestationCore)) },
  };

  const job = jobId;
  let seq = 1;
  const rid = () => `3000000${recordIdBase % 10}-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
  const toolCall = decision.tool_call;

  const offerPayload = {
    tool: "propose_handover",
    inputs: {
      to: "agent:bravo",
      job_id: job,
      tool_call: toolCall,
      terms: { expires_at: expiresAt },
      decision: { id: decision.id, output_hash: decisionHash, nonce, expires_at: expiresAt },
    },
    outputs: { state: "offered", job_id: job },
  };
  const offer = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "propose_handover", version: "profile-1", scope: "handover" },
      createdAt: offerAt,
      provenanceClass: "CORE-GUARD DECISION OFFER (SYNTHETIC)",
      payload: offerPayload,
    }),
    issuer.privateKey,
    "cg-issuer-1"
  );

  const accPayload = {
    tool: "respond_handover",
    inputs: { offer: cite(offer), responder: "agent:bravo" },
    outputs: { verdict: "accepted", offer: cite(offer), job_id: job },
  };
  const acceptance = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "respond_handover", version: "profile-1", scope: "handover" },
      createdAt: acceptAt,
      provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
      payload: accPayload,
    }),
    executor.privateKey,
    "zg-executor-1"
  );

  const exePayload = {
    tool: toolCall.name,
    inputs: {
      acceptance: cite(acceptance),
      executor: "agent:bravo",
      tool_call: toolCall,
      decision: { id: decision.id, output_hash: decisionHash, nonce, expires_at: expiresAt },
    },
    outputs: { result, job_id: job },
  };
  const execution = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: toolCall.name, version: "synthetic-1", scope: "work" },
      createdAt: execAt,
      provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
      payload: exePayload,
    }),
    executor.privateKey,
    "zg-executor-1"
  );

  const pktPayload = {
    tool: "handover",
    inputs: { offer: cite(offer), acceptance: cite(acceptance), execution_receipt: cite(execution), job_id: job, decision: { id: decision.id, output_hash: decisionHash } },
    outputs: { delivered: { job_id: job, result }, chain: "complete" },
  };
  const packet = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "handover", version: "profile-1", scope: "handover" },
      createdAt: packetAt,
      provenanceClass: "EXECUTED BY BRAVO (SYNTHETIC)",
      payload: pktPayload,
    }),
    executor.privateKey,
    "zg-executor-1"
  );

  const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  const scope = {
    schema: ASSURANCE_SCHEMA,
    fixture: "SYNTHETIC — not a production receipt, decision or payment",
    decision_id: decision.id,
    decision_hash: decisionHash,
    nonce,
    evaluation_time_hint: EVAL_NOW,
    boundaries: [
      "Synthetic fixture records and keys; no customer data and no payment.",
      "A verified bundle proves records match pinned keys and one chain; it does not prove the work was correct or that policy was fair.",
      "Evaluation time is supplied by the verifier; there is no trusted clock in this package.",
      "Replay checking is a verifier-side consumed-decision set, not a distributed consensus store.",
    ],
  };

  const packFiles = {
    "decision.json": decisionBytes,
    "decision_attestation.json": json(attestation),
    "offer.json": json(offer),
    "acceptance.json": json(acceptance),
    "execution.json": json(execution),
    "packet.json": json(packet),
    "scope.json": json(scope),
  };
  const { manifestPin } = sealBundle(packFiles);
  const aBytes = anchorBytes(theAnchor);
  return {
    packFiles,
    anchor: theAnchor,
    anchorBytes: aBytes,
    manifestBytes: packFiles["manifest.json"],
    pins: { anchorPin: digest(aBytes), manifestPin },
    records: { decision, decisionBytes, attestation, offer, acceptance, execution, packet },
    keys: { issuer, executor },
    times: { evaluationTime: EVAL_NOW, expiresAt, issuedAt, offerAt, acceptAt, execAt, packetAt },
  };
}

function readJsonIfPresent(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function readPackDir(packDir) {
  const files = {};
  for (const name of readdirSync(packDir)) {
    const p = join(packDir, name);
    if (statSync(p).isFile()) files[name] = readFileSync(p);
  }
  return files;
}

/**
 * Cold verifier. Reads only the pack directory, the external trust anchor and
 * verifier-owned inputs. Never trusts a time, pin, key or "verified" flag
 * carried inside the pack.
 *
 * Returns { outcome, exitCode, checks, failures, rejection }.
 */
export function verifyAssurance(packDir, opts = {}) {
  const checks = [];
  const failures = [];
  const rejection = [];
  const check = (name, ok, detail, code = "") => {
    checks.push({ name, ok: Boolean(ok), detail, code: ok ? "OK" : code });
    return Boolean(ok);
  };
  const fail = (code, message) => { failures.push({ code, message }); };
  const reject = (name, detail, code, message) => {
    checks.push({ name, ok: false, rejected: true, detail, code });
    rejection.push(message);
  };

  // Verifier input: pins and evaluation time are required, never inferred from the pack.
  const { anchorPath, anchorPin, manifestPin, now, seenDecisions } = opts;
  if (!anchorPin || !/^sha256:[0-9a-f]{64}$/.test(anchorPin)) {
    check("trust anchor pin supplied out of band", false, "missing or malformed --trust-anchor-pin sha256:...", "ANCHOR_PIN_REQUIRED");
    fail("ANCHOR_PIN_REQUIRED", "trust anchor pin is required");
  }
  if (!manifestPin || !/^sha256:[0-9a-f]{64}$/.test(manifestPin)) {
    check("pack manifest pin supplied out of band", false, "missing or malformed --expected-manifest-sha256 sha256:...", "MANIFEST_PIN_REQUIRED");
    fail("MANIFEST_PIN_REQUIRED", "manifest pin is required");
  }
  if (!isUtcTimestamp(now)) {
    check("evaluation time is a valid UTC timestamp", false, `invalid --now ${JSON.stringify(now)}; time source is required and not trusted from the pack`, "INVALID_EVALUATION_TIME");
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
      if (anchorPin && actualPin !== anchorPin) {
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
        check("trust anchor parses", false, `${error.message}`, "ANCHOR_MALFORMED");
        fail("ANCHOR_MALFORMED", "trust anchor is malformed");
        anchor = null;
      }
    }
  }

  const anchorKeys = new Map();
  if (anchor) {
    let keysOk = true;
    for (const key of anchor.keys) {
      if (!key || typeof key.key_id !== "string" || typeof key.public_key !== "string" || typeof key.role !== "string" || key.algorithm !== "Ed25519") {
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

  // Pack files and external manifest pin.
  let packFiles = null;
  try {
    packFiles = readPackDir(packDir);
  } catch (error) {
    check("evidence pack loads", false, `${error?.code ?? "Error"}`, "PACK_MISSING");
    fail("PACK_MISSING", "evidence pack directory cannot be read");
  }
  let manifest = null;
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
      try {
        manifest = JSON.parse(manifestBytes.toString("utf8"));
        if (manifest?.schema !== MANIFEST_SCHEMA || !manifest.files || typeof manifest.files !== "object") throw new Error("unexpected manifest schema");
      } catch (error) {
        check("pack manifest parses", false, error.message, "MANIFEST_MALFORMED");
        fail("MANIFEST_MALFORMED", "manifest.json is malformed");
        manifest = null;
      }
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

  const required = ["decision.json", "decision_attestation.json", "offer.json", "acceptance.json", "execution.json", "packet.json", "scope.json"];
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

  // Only continue business checks when structural verification did not fail.
  if (failures.length > 0 || !anchor || !packFiles || required.some((n) => !loaded[n])) {
    return finish();
  }

  const { "decision.json": decision, "decision_attestation.json": attestation, "offer.json": offer, "acceptance.json": acceptance, "execution.json": execution, "packet.json": packet, "scope.json": scope } = loaded;
  const decisionBytes = packFiles["decision.json"];
  const decisionHash = digest(decisionBytes);

  // Decision record authenticity and canonical form.
  const decisionCanonical = canonicalJson(decision) === decisionBytes.toString("utf8");
  if (!check("decision.json bytes are canonical JSON", decisionCanonical, decisionCanonical ? "canonical bytes match" : "bytes differ from canonical JSON", "DECISION_NONCANONICAL")) {
    fail("DECISION_NONCANONICAL", "decision.json is not canonical JSON");
  }
  const decisionShape = decision?.schema === "coreguard.authorization-decision/1" && decision?.kind === "authorization_decision" && typeof decision?.id === "string" && typeof decision?.issuer === "string";
  if (!check("decision record has the CoreGuard schema", decisionShape, decisionShape ? `schema ${decision.schema}, issuer ${decision.issuer}` : "unexpected decision schema or fields", "DECISION_SCHEMA")) {
    fail("DECISION_SCHEMA", "decision.json is not a CoreGuard authorization decision record");
  }

  // Attestation: binds the decision hash, window and nonce, signed by the issuer key.
  const att = attestation ?? {};
  const attestationOk = att.schema === ATTESTATION_SCHEMA && att.decision_id === decision.id && att.decision_hash === decisionHash && att.signing_key_id === "cg-issuer-1" && typeof att.nonce === "string" && att.nonce.length > 0 && isUtcTimestamp(att.issued_at) && isUtcTimestamp(att.expires_at) && att.expires_at > att.issued_at;
  if (!check("decision attestation binds decision id, hash, window and nonce", attestationOk, attestationOk ? `decision_hash ${decisionHash}, window ${att.issued_at}..${att.expires_at}` : "attestation fields do not bind the decision and window", "ATTESTATION_FIELDS")) {
    fail("ATTESTATION_FIELDS", "decision attestation is missing or does not bind the decision");
  }
  const attSig = verifyRecordSignature(attestation, anchorKeys);
  if (!check("decision attestation signature verifies with a pinned key", attSig.ok, attSig.detail, attSig.code)) {
    fail(attSig.code, "decision attestation signature check failed");
  } else {
    const keyState = anchorKeyCheck(attSig.key, "issuer", att.issued_at, anchor);
    if (!check("decision attestation signer is an active, non-revoked issuer key", keyState.ok, keyState.detail, keyState.code)) {
      fail(keyState.code, "decision attestation signer is not an active issuer key");
    }
  }
  const verdictOk = att.verdict === decision.verdict && canonicalJson(att.tool_call) === canonicalJson(decision.tool_call);
  if (!check("attestation verdict and tool_call equal the decision record", verdictOk, verdictOk ? `verdict ${decision.verdict}, tool_call ${canonicalJson(decision.tool_call)}` : "attestation and decision disagree", "ATTESTATION_DECISION_MISMATCH")) {
    fail("ATTESTATION_DECISION_MISMATCH", "attestation does not match the decision record");
  }
  if (decision.verdict !== "allow") {
    rejection.push(`decision verdict is ${JSON.stringify(decision.verdict)}; only allow permits execution`);
  }

  // Record signatures and roles for offer, acceptance, execution, packet.
  const signedRecords = [
    ["offer", offer, "issuer", "issuer"],
    ["acceptance", acceptance, "executor", "executor"],
    ["execution", execution, "executor", "executor"],
    ["packet", packet, "executor", "handover"],
  ];
  for (const [label, record, role, anchorRole] of signedRecords) {
    const sig = verifyRecordSignature(record, anchorKeys);
    if (!check(`${label} signature verifies with a pinned key`, sig.ok, sig.detail, sig.code)) {
      fail(sig.code, `${label} signature check failed`);
      continue;
    }
    const state = anchorKeyCheck(sig.key, anchorRole, record.created_at, anchor);
    if (!check(`${label} signer is an active, non-revoked ${role} key`, state.ok, state.detail, state.code)) {
      fail(state.code, `${label} signer is not an allowed ${role} key`);
    }
  }

  // Reuse the hardened AER-1 approval-binding chain for structure and coverage.
  const chainVerdict = verifyChain({ offer, acceptance, execution, packet });
  for (const c of chainVerdict.checks) {
    if (!c.ok) check(`approval-binding: ${c.name}`, false, c.detail, "CHAIN_CHECK");
  }
  const chainOk = chainVerdict.outcome === "CHAIN VERIFIED";
  if (!chainOk) {
    if (chainVerdict.exitCode === 1) {
      check("approval-binding chain verifies offer -> acceptance -> execution -> packet", false, `approval-binding verifier returned ${chainVerdict.outcome}: ${chainVerdict.failures[0] ?? ""}`, "CHAIN_VERIFICATION_FAILED");
      fail("CHAIN_VERIFICATION_FAILED", `approval-binding chain failed: ${chainVerdict.failures[0] ?? chainVerdict.outcome}`);
    } else {
      reject("approval-binding chain verifies offer -> acceptance -> execution -> packet", `approval-binding verifier returned ${chainVerdict.outcome}`, "CHAIN_NOT_COVERED", chainVerdict.rejection[0] ?? chainVerdict.outcome);
    }
  } else {
    check("approval-binding chain verifies offer -> acceptance -> execution -> packet", true, "hardened AER-1 approval-binding verifier returned CHAIN VERIFIED");
  }

  // Decision -> execution binding beyond the unsigned chain.
  const offerP = payloadOf(offer);
  const exeP = payloadOf(execution);
  const pktP = payloadOf(packet);
  const expectDecisionRef = { id: decision.id, output_hash: decisionHash, nonce: att.nonce, expires_at: att.expires_at };
  const offerDecision = offerP.inputs?.decision ?? {};
  const exeDecision = exeP.inputs?.decision ?? {};
  const pktDecision = pktP.inputs?.decision ?? {};
  const offerBinds = canonicalJson(offerDecision) === canonicalJson(expectDecisionRef) && canonicalJson(offerP.inputs?.tool_call) === canonicalJson(decision.tool_call);
  const offerDetail = offerBinds ? `decision ${decision.id}, hash ${decisionHash}` : `offer carries ${canonicalJson(offerDecision)} and tool_call ${canonicalJson(offerP.inputs?.tool_call)}`;
  if (offerBinds) check("offer commits the decision id, hash, nonce, expiry and exact tool_call", true, offerDetail);
  else reject("offer commits the decision id, hash, nonce, expiry and exact tool_call", offerDetail, "OFFER_DECISION_MISMATCH", "offer does not commit the exact decision");
  const exeBinds = canonicalJson(exeDecision) === canonicalJson(expectDecisionRef) && canonicalJson(exeP.inputs?.tool_call) === canonicalJson(decision.tool_call) && exeP.inputs?.executor === "agent:bravo";
  const exeDetail = exeBinds ? "execution bound to the decision and executor" : `execution carries decision ${canonicalJson(exeDecision)}, executor ${exeP.inputs?.executor}, tool_call ${canonicalJson(exeP.inputs?.tool_call)}`;
  if (exeBinds) check("execution names the same decision, nonce, executor and exact tool_call", true, exeDetail);
  else reject("execution names the same decision, nonce, executor and exact tool_call", exeDetail, "EXECUTION_DECISION_MISMATCH", "execution is not the exact decision-covered tool call");
  const pktBinds = pktDecision.id === decision.id && pktDecision.output_hash === decisionHash;
  if (pktBinds) check("packet cites the same decision id and hash", true, "packet decision citation matches");
  else reject("packet cites the same decision id and hash", `packet cites ${canonicalJson(pktDecision)}`, "PACKET_DECISION_MISMATCH", "packet does not cite the decision");
  const scopeDecision = scope?.decision_id === decision.id && scope?.decision_hash === decisionHash && scope?.nonce === att.nonce;
  if (!check("scope fixture note names the same decision, hash and nonce", scopeDecision, scopeDecision ? "scope note matches" : "scope note disagrees with the decision", "SCOPE_MISMATCH")) {
    fail("SCOPE_MISMATCH", "scope.json does not match the decision");
  }

  // Lifecycle: HOLD, expiry, order, future timestamps, evaluation time.
  const nowMs = Date.parse(now);
  const issuedMs = Date.parse(att.issued_at);
  const expiresMs = Date.parse(att.expires_at);
  if (isUtcTimestamp(att.issued_at) && isUtcTimestamp(now) && nowMs < issuedMs) {
    reject("evaluation time is within the decision window", `evaluation time ${now} precedes issue ${att.issued_at}`, "EVALUATION_BEFORE_ISSUE", "evaluation time precedes the decision issue time");
  }
  if (isUtcTimestamp(att.expires_at) && isUtcTimestamp(now) && nowMs > expiresMs) {
    reject("evaluation time is within the decision window", `evaluation time ${now} is after expiry ${att.expires_at}`, "DECISION_EXPIRED", "decision expired before the evaluation time");
  }
  const recordTimes = [
    ["offer", offer.created_at],
    ["acceptance", acceptance.created_at],
    ["execution", execution.created_at],
    ["packet", packet.created_at],
  ];
  let timesValid = true;
  for (const [label, ts] of recordTimes) {
    if (!isUtcTimestamp(ts)) {
      timesValid = false;
      check(`${label} created_at has valid UTC form`, false, `invalid timestamp ${JSON.stringify(ts)}`, "INVALID_TIMESTAMP");
    }
  }
  if (!timesValid) {
    fail("INVALID_TIMESTAMP", "one or more record timestamps are not valid UTC timestamps");
  } else {
    check("every record timestamp has valid UTC form", true, "all record times are RFC 3339 UTC");
    if (isUtcTimestamp(att.issued_at) && offer.created_at < att.issued_at) rejection.push("offer predates the decision issue time");
    if (isUtcTimestamp(att.issued_at) && execution.created_at < att.issued_at) rejection.push("execution predates the decision issue time");
    if (isUtcTimestamp(att.expires_at) && execution.created_at > att.expires_at) rejection.push("execution occurred after the decision expired");
    if (isUtcTimestamp(att.expires_at) && acceptance.created_at > att.expires_at) rejection.push("acceptance occurred after the decision expired");
    if (isUtcTimestamp(att.expires_at) && packet.created_at > att.expires_at) rejection.push("handover packet occurred after the decision expired");
    for (const [label, ts] of recordTimes) {
      if (isUtcTimestamp(now) && ts > now) rejection.push(`${label} created_at is in the future relative to the evaluation time`);
    }
  }

  // Replay: verifier-owned consumed set, keyed by decision id and nonce.
  let consumed = [];
  if (seenDecisions) {
    const loadedSeen = readJsonIfPresent(seenDecisions);
    if (!loadedSeen.ok || !Array.isArray(loadedSeen.value?.consumed)) {
      check("consumed-decision set parses", false, `cannot read ${seenDecisions}`, "SEEN_SET_INVALID");
      fail("SEEN_SET_INVALID", "consumed-decision set is unreadable or malformed");
    } else {
      consumed = loadedSeen.value.consumed;
      check("consumed-decision set parses", true, `${consumed.length} consumed entries`);
    }
  }
  const replay = consumed.some((entry) => entry && (entry.decision_id === decision.id || (att.nonce && entry.nonce === att.nonce)));
  if (!check("decision id and nonce are not already consumed", !replay, replay ? "decision id or nonce appears in the verifier's consumed set" : "not previously consumed", "REPLAY")) {
    rejection.push("decision already consumed (replay); one decision covers one execution");
  }

  return finish();

  function finish() {
    if (failures.length > 0) {
      return { outcome: "CHAIN VERIFICATION FAILED", exitCode: 1, checks, failures, rejection };
    }
    if (rejection.length > 0) {
      return { outcome: `REJECTED: ${rejection[0]}`, exitCode: 2, checks, failures, rejection };
    }
    return { outcome: "EXECUTION ASSURANCE VERIFIED", exitCode: 0, checks, failures, rejection };
  }
}

export { payloadOf, digest };
