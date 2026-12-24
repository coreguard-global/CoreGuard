#!/usr/bin/env node
/**
 * VAR/1 offline-assurance handoff archive.
 *
 * Builds and verifies one deterministic ZIP matching the intake shape proposed
 * by Metrecept in agentic-commerce-protocol#329 (comment 7982392026):
 *
 *   var1-receipt.json   VAR/1 receipt and attestation (exact fixture bytes)
 *   var1-intent.json    approval intent used by the verifier
 *   baseline.json       offline assurance baseline report
 *   pins.json           issuer key id, public key, validity window and digests
 *   manifest.json       SHA-256 pins and source pins for the four files above
 *
 * ZIP bytes are deterministic: STORE only, fixed 2001-01-01 UTC member
 * timestamps, fixed member order, unix mode 0644. No wall clock, no network.
 * manifest.json does not hash itself; its own digest is printed by the CLI and
 * is the value to quote when handing the archive over.
 *
 * Usage:
 *   node examples/var1-offline-assurance/handoff.mjs            check committed archive
 *   node examples/var1-offline-assurance/handoff.mjs --write    rewrite committed archive
 *   node examples/var1-offline-assurance/handoff.mjs --out <path>
 *   node examples/var1-offline-assurance/handoff.mjs --verify <path>
 *
 * Exit: 0 verified, 1 verification failed, 2 usage/read error.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildBaselineReport,
  serializeReport,
  SUPPLIED_NOW,
  VAR1_KEY_ID,
  VAR1_RECEIPT_ID,
} from "./assurance.mjs";
import { inspectReceipt } from "../var1-pilot-kit/receipt.mjs";
import { createKeyring, pinKey } from "../../packages/agent-commerce/trust.mjs";

export const HANDOFF_SPEC = "CG-VAR1-ASSURANCE-HANDOFF/1";
export const HANDOFF_NAMES = Object.freeze([
  "var1-receipt.json",
  "var1-intent.json",
  "baseline.json",
  "pins.json",
  "manifest.json",
]);
const PINNED_NAMES = HANDOFF_NAMES.filter((name) => name !== "manifest.json");
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_RECEIPT = path.join(HERE, "fixtures", "var1-receipt.json");
const FIXTURE_INTENT = path.join(HERE, "fixtures", "var1-intent.json");
export const HANDOFF_ARCHIVE_PATH = path.join(HERE, "var1-assurance-handoff.zip");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const jsonBytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build the four pinned members plus manifest.json, in fixed order. */
export function buildHandoffFiles() {
  const receiptBytes = fs.readFileSync(FIXTURE_RECEIPT);
  const intentBytes = fs.readFileSync(FIXTURE_INTENT);
  const receipt = JSON.parse(receiptBytes.toString("utf8"));
  const intent = JSON.parse(intentBytes.toString("utf8"));
  const report = buildBaselineReport();
  const baselineBytes = Buffer.from(serializeReport(report), "utf8");

  const receiptId = "urn:sha256:" + sha256(receiptBytes);
  if (receiptId !== VAR1_RECEIPT_ID) throw new Error("fixture receipt id changed: " + receiptId);
  if (receipt.attestation?.issuer?.keyId !== VAR1_KEY_ID) throw new Error("fixture key id changed");
  if (report.records?.var1?.offline_result !== "VERIFIED") throw new Error("baseline is not VERIFIED");

  const pins = {
    spec: "CG-VAR1-ASSURANCE-PINS/1",
    issuer: {
      key_id: receipt.attestation.issuer.keyId,
      algorithm: "Ed25519",
      public_key_pem: receipt.attestation.issuer.publicKeyPem,
      source_pin: "var1-receipt.json#/attestation/issuer",
      note: "Key id and public key are read from the receipt envelope and supplied by the verifier as the pin.",
    },
    validity_window: {
      not_before: null,
      not_after: null,
      evaluated_at: "signed issued_at " + SUPPLIED_NOW,
      evaluation_basis: "signed_issued_at",
      status_at_issued_at: "trusted",
      note: "The synthetic fixture supplies no notBefore or notAfter bound. Trust is evaluated at the signed issued_at, which is the issuer's own claim; null bounds are a named freshness gap, not a claim of perpetual validity.",
    },
    subject: {
      receipt_id: receiptId,
      body_digest: receipt.attestation.subject.digest,
      intent_digest: receipt.body.approval.intent_digest,
    },
    intent_merchant_id: intent.merchant_id,
    supplied_now: SUPPLIED_NOW,
    boundary:
      "Pins and digests only. No network, no wall clock, no key server, no signature by the issuer beyond the receipt fixture, and no assertion of accountable ownership or verified existence.",
  };
  const pinsBytes = jsonBytes(pins);

  const fileBytes = {
    "var1-receipt.json": receiptBytes,
    "var1-intent.json": intentBytes,
    "baseline.json": baselineBytes,
    "pins.json": pinsBytes,
  };
  const manifest = {
    tool: "CoreGuard VAR/1 assurance handoff",
    spec: HANDOFF_SPEC,
    hash_algorithm: "sha256",
    self_excluded: ["manifest.json"],
    created_for:
      "External-assurance intake shape proposed in agentic-commerce-protocol#329: digests and pins in, report out.",
    clock_policy: "Deterministic output; no wall clock and no network.",
    files: {
      "var1-receipt.json": {
        bytes: receiptBytes.length,
        sha256: sha256(receiptBytes),
        source_pin: "examples/var1-offline-assurance/fixtures/var1-receipt.json",
        role: "VAR/1 receipt envelope (attestation plus body)",
      },
      "var1-intent.json": {
        bytes: intentBytes.length,
        sha256: sha256(intentBytes),
        source_pin: "examples/var1-offline-assurance/fixtures/var1-intent.json",
        role: "Approval intent the verifier holds",
      },
      "baseline.json": {
        bytes: baselineBytes.length,
        sha256: sha256(baselineBytes),
        source_pin: "generated by examples/var1-offline-assurance/run.mjs --write",
        role: "Offline assurance baseline report",
      },
      "pins.json": {
        bytes: pinsBytes.length,
        sha256: sha256(pinsBytes),
        source_pin:
          "derived from var1-receipt.json#/attestation/issuer plus the synthetic fixture trust pin",
        role: "Issuer key pin, validity window and subject digests",
      },
    },
    boundary:
      "Offline consistency package only. Not a Metrecept report, not an NDA-scoped engagement, not a certification, not evidence of delivery, settlement, authority or verified existence. Inclusion of this shape in the repository is not an endorsement or partnership claim.",
  };
  const manifestBytes = jsonBytes(manifest);
  return {
    order: [...HANDOFF_NAMES],
    files: { ...fileBytes, "manifest.json": manifestBytes },
    manifest,
    pins,
  };
}

/** Deterministic STORE-only ZIP builder (same container discipline as DDE zip mode). */
export function createHandoffZip(files = buildHandoffFiles()) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const DOS_TIME = 0; // 00:00:00
  const DOS_DATE = 0x0021; // 2001-01-01
  for (const name of files.order) {
    const data = files.files[name];
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, data);
    central.push({ nameBytes, crc, size: data.length, offset });
    offset += 30 + nameBytes.length + data.length;
  }
  const centralStart = offset;
  for (const entry of central) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(0x031e, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(entry.crc, 16);
    cd.writeUInt32LE(entry.size, 20);
    cd.writeUInt32LE(entry.size, 24);
    cd.writeUInt16LE(entry.nameBytes.length, 28);
    cd.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    cd.writeUInt32LE(entry.offset, 42);
    chunks.push(cd, entry.nameBytes);
    offset += 46 + entry.nameBytes.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - centralStart, 12);
  eocd.writeUInt32LE(centralStart, 16);
  chunks.push(eocd);
  return Buffer.concat(chunks);
}

/** Pure-JS ZIP parser: central directory, local walk, CRC-32 and exact layout. */
export function parseHandoffZip(bytes) {
  const issues = [];
  const tailStart = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= tailStart; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { ok: false, issues: ["EOCD_NOT_FOUND"], members: {} };
  const entries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);
  if (entries !== bytes.readUInt16LE(eocd + 8)) issues.push("ENTRY_COUNT_MISMATCH");
  if (cdSize + cdOffset !== eocd) issues.push("CENTRAL_DIRECTORY_LAYOUT");
  if (eocd + 22 !== bytes.length) issues.push("TRAILING_BYTES_AFTER_EOCD");

  const members = {};
  const localEntries = [];
  let pos = 0;
  for (let i = 0; i < entries && pos + 30 <= bytes.length; i++) {
    if (bytes.readUInt32LE(pos) !== 0x04034b50) {
      issues.push(`LOCAL_HEADER_${i}_MISSING`);
      break;
    }
    const method = bytes.readUInt16LE(pos + 8);
    const crc = bytes.readUInt32LE(pos + 14);
    const compSize = bytes.readUInt32LE(pos + 18);
    const uncompSize = bytes.readUInt32LE(pos + 22);
    const nameLen = bytes.readUInt16LE(pos + 26);
    const extraLen = bytes.readUInt16LE(pos + 28);
    const name = bytes.subarray(pos + 30, pos + 30 + nameLen).toString("utf8");
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = bytes.subarray(dataStart, dataStart + compSize);
    if (method !== 0) issues.push(`MEMBER_${name}_METHOD_${method}`);
    if (compSize !== uncompSize) issues.push(`MEMBER_${name}_SIZE_MISMATCH`);
    if (data.length !== compSize) issues.push(`MEMBER_${name}_TRUNCATED`);
    if (crc32(data) !== crc) issues.push(`MEMBER_${name}_CRC_MISMATCH`);
    if (Object.hasOwn(members, name)) issues.push(`MEMBER_${name}_DUPLICATE`);
    members[name] = Buffer.from(data);
    localEntries.push({ name, crc, size: uncompSize, offset: pos });
    pos = dataStart + compSize;
  }
  if (pos !== cdOffset) issues.push("LOCAL_WALK_NOT_AT_CENTRAL_DIRECTORY");
  if (localEntries.length !== entries) issues.push("LOCAL_ENTRY_COUNT_MISMATCH");

  let cdPos = cdOffset;
  for (let i = 0; i < entries; i++) {
    if (cdPos + 46 > eocd || bytes.readUInt32LE(cdPos) !== 0x02014b50) {
      issues.push(`CENTRAL_HEADER_${i}_INVALID`);
      break;
    }
    const method = bytes.readUInt16LE(cdPos + 10);
    const crc = bytes.readUInt32LE(cdPos + 16);
    const size = bytes.readUInt32LE(cdPos + 20);
    const nameLen = bytes.readUInt16LE(cdPos + 28);
    const extraLen = bytes.readUInt16LE(cdPos + 30);
    const commentLen = bytes.readUInt16LE(cdPos + 32);
    const offset = bytes.readUInt32LE(cdPos + 42);
    const name = bytes.subarray(cdPos + 46, cdPos + 46 + nameLen).toString("utf8");
    const local = localEntries.find((entry) => entry.name === name);
    if (!local) issues.push(`CENTRAL_${name}_NO_LOCAL_ENTRY`);
    else if (local.offset !== offset || local.crc !== crc || local.size !== size) {
      issues.push(`CENTRAL_${name}_MISMATCH`);
    }
    if (method !== 0) issues.push(`CENTRAL_${name}_METHOD_${method}`);
    cdPos += 46 + nameLen + extraLen + commentLen;
  }
  if (cdPos !== eocd) issues.push("CENTRAL_DIRECTORY_SIZE_MISMATCH");
  return { ok: issues.length === 0, issues, members };
}

function validPins(pins, receipt, receiptId, issues) {
  if (!pins || pins.spec !== "CG-VAR1-ASSURANCE-PINS/1") issues.push("PINS_SPEC");
  if (pins?.issuer?.key_id !== VAR1_KEY_ID || pins?.issuer?.key_id !== receipt?.attestation?.issuer?.keyId) {
    issues.push("PINS_KEY_ID_MISMATCH");
  }
  if (pins?.issuer?.public_key_pem !== receipt?.attestation?.issuer?.publicKeyPem) {
    issues.push("PINS_PUBLIC_KEY_MISMATCH");
  }
  if (pins?.issuer?.algorithm !== "Ed25519") issues.push("PINS_ALGORITHM");
  const window = pins?.validity_window;
  if (!window || typeof window !== "object") issues.push("PINS_VALIDITY_WINDOW_MISSING");
  else {
    if (!Object.hasOwn(window, "not_before") || !Object.hasOwn(window, "not_after")) {
      issues.push("PINS_VALIDITY_BOUNDS_MISSING");
    }
    if (window.evaluation_basis !== "signed_issued_at") issues.push("PINS_VALIDITY_BASIS");
    if (window.evaluated_at !== "signed issued_at " + SUPPLIED_NOW) issues.push("PINS_VALIDITY_EVALUATED_AT");
    if (typeof window.note !== "string" || !/freshness gap/.test(window.note)) issues.push("PINS_VALIDITY_NOTE");
  }
  if (pins?.subject?.receipt_id !== receiptId || receiptId !== VAR1_RECEIPT_ID) issues.push("PINS_RECEIPT_ID");
  if (pins?.subject?.body_digest !== receipt?.attestation?.subject?.digest) issues.push("PINS_BODY_DIGEST");
  if (pins?.subject?.intent_digest !== receipt?.body?.approval?.intent_digest) issues.push("PINS_INTENT_DIGEST");
  if (pins?.supplied_now !== SUPPLIED_NOW) issues.push("PINS_SUPPLIED_NOW");
}

/** Verify a handoff archive: ZIP layout, manifest pins, pins file and receipt checks. */
export function verifyHandoffZip(bytes, options = {}) {
  const issues = [];
  const parsed = parseHandoffZip(bytes);
  issues.push(...parsed.issues);
  const members = parsed.members;
  for (const name of HANDOFF_NAMES) if (!members[name]) issues.push(`MISSING_MEMBER_${name}`);
  for (const name of Object.keys(members)) if (!HANDOFF_NAMES.includes(name)) issues.push(`EXTRA_MEMBER_${name}`);

  let manifest = null;
  try {
    manifest = members["manifest.json"] ? JSON.parse(members["manifest.json"].toString("utf8")) : null;
  } catch {
    issues.push("MANIFEST_NOT_JSON");
  }
  if (manifest) {
    if (manifest.spec !== HANDOFF_SPEC) issues.push("MANIFEST_SPEC");
    if (manifest.hash_algorithm !== "sha256") issues.push("MANIFEST_HASH_ALGORITHM");
    if (JSON.stringify(manifest.self_excluded) !== JSON.stringify(["manifest.json"])) issues.push("MANIFEST_SELF_EXCLUDED");
    const keys = Object.keys(manifest.files ?? {}).sort();
    if (JSON.stringify(keys) !== JSON.stringify([...PINNED_NAMES].sort())) issues.push("MANIFEST_FILE_SET");
    for (const name of PINNED_NAMES) {
      const entry = manifest.files?.[name];
      const data = members[name];
      if (!entry || !data) continue;
      if (entry.bytes !== data.length) issues.push(`MANIFEST_BYTES_${name}`);
      if (entry.sha256 !== sha256(data)) issues.push(`MANIFEST_SHA_${name}`);
      if (typeof entry.source_pin !== "string" || entry.source_pin.length === 0) issues.push(`MANIFEST_SOURCE_PIN_${name}`);
      if (typeof entry.role !== "string" || entry.role.length === 0) issues.push(`MANIFEST_ROLE_${name}`);
    }
  }

  let receipt = null;
  let pins = null;
  let intent = null;
  try {
    receipt = members["var1-receipt.json"] ? JSON.parse(members["var1-receipt.json"].toString("utf8")) : null;
  } catch {
    issues.push("RECEIPT_NOT_JSON");
  }
  try {
    intent = members["var1-intent.json"] ? JSON.parse(members["var1-intent.json"].toString("utf8")) : null;
  } catch {
    issues.push("INTENT_NOT_JSON");
  }
  try {
    pins = members["pins.json"] ? JSON.parse(members["pins.json"].toString("utf8")) : null;
  } catch {
    issues.push("PINS_NOT_JSON");
  }

  const receiptId = members["var1-receipt.json"] ? "urn:sha256:" + sha256(members["var1-receipt.json"]) : null;
  if (receipt && pins) validPins(pins, receipt, receiptId, issues);

  if (members["baseline.json"] && !options.skipBaselineFreshness) {
    const fresh = Buffer.from(serializeReport(buildBaselineReport()), "utf8");
    if (!members["baseline.json"].equals(fresh)) issues.push("BASELINE_NOT_FRESH");
  }

  let offlineOutcome = null;
  if (receipt && intent && pins && pins.issuer?.public_key_pem) {
    try {
      const keyring = pinKey(createKeyring({ id: "handoff-verifier" }), {
        publicKeyPem: pins.issuer.public_key_pem,
        issuer: "VAR/1 synthetic fixture pin from pins.json",
        notBefore: pins.validity_window?.not_before ?? null,
        notAfter: pins.validity_window?.not_after ?? null,
      });
      const checked = inspectReceipt({
        bytes: members["var1-receipt.json"].toString("utf8"),
        expectedIntent: intent,
        keyring,
      });
      offlineOutcome = checked.outcome;
      if (checked.outcome !== "VERIFIED") issues.push("RECEIPT_OFFLINE_RESULT_" + checked.outcome);
      if (checked.keyStatus !== "trusted") issues.push("RECEIPT_KEY_STATUS_" + checked.keyStatus);
    } catch (error) {
      issues.push("RECEIPT_CHECK_ERROR: " + error.message);
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    archive_sha256: sha256(bytes),
    archive_bytes: bytes.length,
    files: manifest?.files ?? null,
    offline_result: offlineOutcome,
  };
}

export function handoffSummary() {
  const files = buildHandoffFiles();
  const zip = createHandoffZip(files);
  return {
    spec: HANDOFF_SPEC,
    archive_sha256: sha256(zip),
    archive_bytes: zip.length,
    files: files.manifest.files,
    names: files.order,
  };
}

function main(argv) {
  const usageError = (message) => {
    process.stderr.write("usage: handoff.mjs [--write | --out <path> | --verify <path>]\n" + message + "\n");
    return 2;
  };
  const write = argv.includes("--write");
  const verifyIdx = argv.indexOf("--verify");
  const outIdx = argv.indexOf("--out");
  if (verifyIdx >= 0) {
    if (argv.length !== 2 || !argv[verifyIdx + 1]) return usageError("--verify takes exactly one path");
    const target = path.resolve(argv[verifyIdx + 1]);
    let bytes;
    try {
      bytes = fs.readFileSync(target);
    } catch (error) {
      return usageError("cannot read " + target + ": " + error.message);
    }
    const result = verifyHandoffZip(bytes);
    process.stdout.write(
      "handoff verify: " + (result.ok ? "PASS" : "FAIL") + " | sha256=" + result.archive_sha256 + " | bytes=" + result.archive_bytes + "\n",
    );
    for (const issue of result.issues) process.stdout.write("  issue: " + issue + "\n");
    return result.ok ? 0 : 1;
  }
  if (outIdx >= 0) {
    if (argv.length !== 2 || !argv[outIdx + 1]) return usageError("--out takes exactly one path");
    const target = path.resolve(argv[outIdx + 1]);
    const files = buildHandoffFiles();
    const zip = createHandoffZip(files);
    fs.writeFileSync(target, zip);
    process.stdout.write(
      "wrote " + target + "\narchive sha256 " + sha256(zip) + " (" + zip.length + " bytes)\n",
    );
    return 0;
  }
  if (argv.length > 0 && argv.some((arg) => arg !== "--write")) return usageError("unknown argument: " + argv.join(" "));

  const files = buildHandoffFiles();
  const zip = createHandoffZip(files);
  const archiveSha = sha256(zip);
  if (write) {
    fs.writeFileSync(HANDOFF_ARCHIVE_PATH, zip);
    process.stdout.write("wrote " + path.relative(process.cwd(), HANDOFF_ARCHIVE_PATH) + "\n");
  }
  let committed = null;
  try {
    committed = fs.readFileSync(HANDOFF_ARCHIVE_PATH);
  } catch {
    committed = null;
  }
  const result = verifyHandoffZip(zip);
  const committedMatches = committed !== null && committed.equals(zip);
  const committedResult = committed ? verifyHandoffZip(committed) : null;
  process.stdout.write("VAR1-ASSURANCE-HANDOFF: " + files.order.join(", ") + "\n");
  process.stdout.write(
    "archive: " + zip.length + " bytes | sha256 " + archiveSha + " | manifest pins " + Object.keys(files.manifest.files).length + " files\n",
  );
  for (const name of files.order) {
    const bytes = files.files[name];
    process.stdout.write("  " + name.padEnd(20) + String(bytes.length).padStart(6) + " bytes  sha256 " + sha256(bytes) + "\n");
  }
  if (!result.ok) for (const issue of result.issues) process.stdout.write("  issue: " + issue + "\n");
  if (!committedMatches) process.stdout.write("committed archive differs from a fresh build; rerun with --write if intended\n");
  const ok = result.ok && committedMatches && committedResult?.ok === true;
  process.stdout.write(
    ok
      ? "VAR1-ASSURANCE-HANDOFF: PASS (fresh build is byte-identical to the committed archive)\n"
      : "VAR1-ASSURANCE-HANDOFF: FAIL\n",
  );
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
