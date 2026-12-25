/**
 * Independent OpenTimestamps proof parser and Bitcoin block-header checker.
 *
 * This is intentionally a real parser, not a metadata flag check. It reads the
 * detached OTS proof tree, applies each operation to the supplied root,
 * resolves pending calendar commitments, walks the calendar upgrade proof, and
 * returns the Bitcoin block-header attestation digest and height. The digest
 * can then be compared with the merkle root of an 80-byte Bitcoin block
 * header.
 *
 * Format references:
 *   - https://github.com/opentimestamps/python-opentimestamps
 *   - opentimestamps/core/timestamp.py, op.py, notary.py, serialize.py
 */
import { createHash } from "node:crypto";

export const OTS_HEADER_MAGIC_HEX =
  "004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294";
export const OTS_BITCOIN_ATTESTATION_TAG = "0588960d73d71901";
export const OTS_PENDING_ATTESTATION_TAG = "83dfe30d2ef90c8e";
const MAX_DEPTH = 256;
const MAX_ATTESTATION_BYTES = 8192;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const PENDING_URI_CHARS = /^[A-Za-z0-9\-._/:]+$/;

export class OtsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "OtsError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new OtsError(code, message);
}

function decodeBase64Strict(value, label) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail("OTS_BASE64_INVALID", `${label} is not valid base64`);
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0) fail("OTS_BASE64_INVALID", `${label} decoded to zero bytes`);
  return bytes;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest();

function readVaruint(state) {
  let value = 0;
  let shift = 0;
  for (let i = 0; i < 8; i += 1) {
    if (state.offset >= state.bytes.length) fail("OTS_TRUNCATED", "truncated varuint");
    const byte = state.bytes[state.offset];
    state.offset += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(value)) fail("OTS_VARUINT_RANGE", "varuint exceeds safe integer range");
      return value;
    }
    shift += 7;
  }
  fail("OTS_VARUINT_RANGE", "varuint is too long");
}

function readBytes(state, length) {
  if (!Number.isInteger(length) || length < 0) fail("OTS_LENGTH_INVALID", "negative byte length");
  if (state.offset + length > state.bytes.length) fail("OTS_TRUNCATED", "proof is shorter than declared content");
  const out = state.bytes.subarray(state.offset, state.offset + length);
  state.offset += length;
  return out;
}

function readVarbytes(state, maxLength) {
  const length = readVaruint(state);
  if (length > maxLength) fail("OTS_LENGTH_LIMIT", `varbytes length ${length} exceeds limit ${maxLength}`);
  return readBytes(state, length);
}

function parseAttestation(state, digest, operations) {
  const tag = readBytes(state, 8).toString("hex");
  const payload = readVarbytes(state, MAX_ATTESTATION_BYTES);
  const digestHex = Buffer.from(digest).toString("hex");
  if (tag === OTS_BITCOIN_ATTESTATION_TAG) {
    const payloadState = { bytes: payload, offset: 0 };
    const height = readVaruint(payloadState);
    if (payloadState.offset !== payload.length) fail("OTS_ATTESTATION_TRAILING", "bitcoin attestation has trailing bytes");
    if (height > 0xffffffff) fail("OTS_HEIGHT_RANGE", "bitcoin height is out of range");
    if (digest.length !== 32) fail("OTS_BITCOIN_DIGEST_LENGTH", "bitcoin attestation digest is not 32 bytes");
    return { type: "bitcoin", tag, height, digest_hex: digestHex, operations };
  }
  if (tag === OTS_PENDING_ATTESTATION_TAG) {
    const payloadState = { bytes: payload, offset: 0 };
    const uriBytes = readVarbytes(payloadState, 1000);
    if (payloadState.offset !== payload.length) fail("OTS_ATTESTATION_TRAILING", "pending attestation has trailing bytes");
    const uri = uriBytes.toString("utf8");
    if (!PENDING_URI_CHARS.test(uri)) fail("OTS_PENDING_URI_INVALID", "pending attestation URI has invalid characters");
    return { type: "pending", tag, uri, digest_hex: digestHex, operations };
  }
  return { type: "unknown", tag, payload_hex: Buffer.from(payload).toString("hex"), digest_hex: digestHex, operations };
}

/**
 * Parse a serialized OTS Timestamp tree rooted at `initialDigest`.
 * Throws OtsError on malformed bytes. Returns every attestation with the
 * digest produced by applying the path's operations to the root.
 */
export function parseOtsTimestamp(bytesOrBase64, initialDigestHex, options = {}) {
  const bytes = Buffer.isBuffer(bytesOrBase64) || bytesOrBase64 instanceof Uint8Array
    ? Buffer.from(bytesOrBase64)
    : decodeBase64Strict(bytesOrBase64, "timestamp");
  let initial;
  try {
    initial = Buffer.from(String(initialDigestHex), "hex");
  } catch {
    fail("OTS_ROOT_INVALID", "initial digest is not hex");
  }
  if (!/^[0-9a-fA-F]+$/.test(String(initialDigestHex)) || initial.length === 0) {
    fail("OTS_ROOT_INVALID", "initial digest must be hex");
  }
  const state = { bytes, offset: 0 };
  const attestations = [];

  function parseNode(message, depth, operations) {
    if (depth > MAX_DEPTH) fail("OTS_DEPTH_LIMIT", "timestamp recursion limit reached");
    const seenOps = new Set();
    const entry = (tag) => {
      if (tag === 0x00) {
        attestations.push(parseAttestation(state, message, operations));
        return;
      }
      let next;
      let opName;
      if (tag === 0x08) {
        opName = "sha256";
        next = sha256(message);
      } else if (tag === 0x02) {
        opName = "sha1";
        next = createHash("sha1").update(message).digest();
      } else if (tag === 0x03) {
        opName = "ripemd160";
        next = createHash("ripemd160").update(message).digest();
      } else if (tag === 0xf0 || tag === 0xf1) {
        const arg = readVarbytes(state, MAX_MESSAGE_BYTES);
        opName = `${tag === 0xf0 ? "append" : "prepend"}:${arg.toString("hex")}`;
        if (message.length + arg.length > MAX_MESSAGE_BYTES) fail("OTS_MESSAGE_LIMIT", "timestamp message exceeds limit");
        next = tag === 0xf0 ? Buffer.concat([message, arg]) : Buffer.concat([arg, message]);
      } else if (tag === 0xf2) {
        opName = "reverse";
        next = Buffer.from(message).reverse();
      } else if (tag === 0xf3) {
        opName = "hexlify";
        next = Buffer.from(Buffer.from(message).toString("hex"), "ascii");
      } else if (tag === 0x67) {
        fail("OTS_OP_UNSUPPORTED_KECCAK256", "keccak256 operation is not supported by this verifier");
      } else {
        fail("OTS_OP_UNKNOWN_TAG", `unknown timestamp operation tag 0x${tag.toString(16)}`);
      }
      if (seenOps.has(opName)) fail("OTS_OP_REPEATED", `operation ${opName} is repeated at one timestamp node`);
      seenOps.add(opName);
      parseNode(next, depth + 1, operations.concat(opName));
    };

    if (state.offset >= state.bytes.length) fail("OTS_TRUNCATED", "timestamp ended before its first tag");
    let tag = state.bytes[state.offset];
    state.offset += 1;
    while (tag === 0xff) {
      if (state.offset >= state.bytes.length) fail("OTS_TRUNCATED", "fork marker has no following tag");
      entry(state.bytes[state.offset]);
      state.offset += 1;
      if (state.offset >= state.bytes.length) fail("OTS_TRUNCATED", "timestamp ended after a forked entry");
      tag = state.bytes[state.offset];
      state.offset += 1;
    }
    entry(tag);
  }

  parseNode(initial, 0, []);
  if (state.offset !== bytes.length) fail("OTS_TRAILING_BYTES", "timestamp has trailing bytes");
  return {
    bytes_length: bytes.length,
    initial_digest_hex: initial.toString("hex"),
    attestations,
    ...(options.extra ?? {}),
  };
}

/** Parse a detached `.ots` proof, optionally checking its initial digest. */
export function parseOtsProof(base64, options = {}) {
  const bytes = decodeBase64Strict(base64, "proof");
  const magic = bytes.subarray(0, 31).toString("hex");
  if (magic !== OTS_HEADER_MAGIC_HEX) fail("OTS_MAGIC_INVALID", "proof has an invalid OpenTimestamps magic");
  if (bytes.length < 65) fail("OTS_TOO_SHORT", "proof is shorter than the OTS header");
  const version = bytes[31];
  if (version !== 1) fail("OTS_VERSION_UNSUPPORTED", `unsupported OTS version ${version}`);
  const hashOp = bytes[32];
  if (hashOp !== 0x08) fail("OTS_HASH_OP_UNSUPPORTED", `unsupported OTS file hash operation 0x${hashOp.toString(16)}`);
  const digest = bytes.subarray(33, 65);
  const digestHex = digest.toString("hex");
  if (options.expectedRootHex !== undefined) {
    const expected = String(options.expectedRootHex).toLowerCase().replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(expected) || digestHex !== expected) {
      fail("OTS_ROOT_MISMATCH", "proof initial digest does not match the expected root");
    }
  }
  const tree = parseOtsTimestamp(bytes.subarray(65), digestHex);
  return {
    version,
    hash_op: "sha256",
    digest_hex: digestHex,
    bytes_length: bytes.length,
    attestations: tree.attestations,
  };
}

/**
 * Verify one captured calendar attestation from end to end:
 *   detached proof rooted at the slot root -> pending commitment -> calendar
 *   upgrade proof rooted at that commitment -> Bitcoin block-header attestation.
 */
export function verifyOtsAttestationChain({ ots_b64, upgrade_b64, root_hex, calendar }) {
  const issues = [];
  let proof = null;
  let upgrade = null;
  let pending = null;
  try {
    proof = parseOtsProof(ots_b64, { expectedRootHex: root_hex });
  } catch (error) {
    issues.push(error.code ?? "OTS_PROOF_PARSE_FAILED");
  }
  if (proof) {
    const pendingAttestations = proof.attestations.filter((attestation) => attestation.type === "pending");
    if (pendingAttestations.length === 0) issues.push("OTS_PENDING_ATTESTATION_MISSING");
    pending = calendar
      ? pendingAttestations.find((attestation) => attestation.uri === calendar)
      : pendingAttestations[0];
    if (!pending) issues.push("OTS_PENDING_CALENDAR_MISMATCH");
  }
  if (pending && typeof upgrade_b64 === "string") {
    try {
      upgrade = parseOtsTimestamp(upgrade_b64, pending.digest_hex);
    } catch (error) {
      issues.push(error.code ?? "OTS_UPGRADE_PARSE_FAILED");
    }
  } else if (pending && upgrade_b64 === undefined) {
    issues.push("OTS_UPGRADE_MISSING");
  }
  const bitcoin = upgrade ? upgrade.attestations.filter((attestation) => attestation.type === "bitcoin") : [];
  if (upgrade && bitcoin.length === 0) issues.push("OTS_BITCOIN_ATTESTATION_MISSING");
  if (upgrade) {
    const unknown = upgrade.attestations.filter((attestation) => attestation.type === "unknown");
    if (unknown.length > 0) issues.push("OTS_UNKNOWN_ATTESTATION_PRESENT");
  }
  return {
    ok: issues.length === 0,
    issues,
    calendar: pending?.uri ?? calendar ?? null,
    pending_digest_hex: pending?.digest_hex ?? null,
    pending_operations: pending?.operations ?? [],
    bitcoin_attestations: bitcoin.map((attestation) => ({
      height: attestation.height,
      digest_hex: attestation.digest_hex,
      operations_count: attestation.operations.length,
    })),
    upgrade_bytes: upgrade?.bytes_length ?? null,
  };
}

/**
 * Verify an 80-byte Bitcoin block header and its proof-of-work hash.
 * OTS compares the attestation digest with the merkle root in internal byte
 * order (the exact bytes at offsets 36..68 of the header).
 */
export function verifyBitcoinBlockHeader({ header_hex, expected_hash, expected_merkle_root_internal_hex, expected_merkle_root_display_hex, expected_time }) {
  const issues = [];
  if (typeof header_hex !== "string" || !/^[0-9a-fA-F]{160}$/.test(header_hex)) {
    return { ok: false, issues: ["BITCOIN_HEADER_FORMAT_INVALID"], block_hash: null, merkle_root_internal_hex: null, merkle_root_display_hex: null, block_time: null };
  }
  const header = Buffer.from(header_hex, "hex");
  const blockHash = Buffer.from(sha256(sha256(header))).reverse().toString("hex");
  const merkleInternal = header.subarray(36, 68);
  const merkleInternalHex = merkleInternal.toString("hex");
  const merkleDisplayHex = Buffer.from(merkleInternal).reverse().toString("hex");
  const blockTime = header.readUInt32LE(68);
  if (expected_hash !== undefined && blockHash !== String(expected_hash).toLowerCase()) issues.push("BITCOIN_HEADER_HASH_MISMATCH");
  if (expected_merkle_root_internal_hex !== undefined && merkleInternalHex !== String(expected_merkle_root_internal_hex).toLowerCase()) {
    issues.push("BITCOIN_HEADER_MERKLE_ROOT_MISMATCH");
  }
  if (expected_merkle_root_display_hex !== undefined && merkleDisplayHex !== String(expected_merkle_root_display_hex).toLowerCase()) {
    issues.push("BITCOIN_HEADER_MERKLE_ROOT_MISMATCH");
  }
  if (expected_time !== undefined && blockTime !== expected_time) issues.push("BITCOIN_HEADER_TIME_MISMATCH");
  return {
    ok: issues.length === 0,
    issues,
    block_hash: blockHash,
    merkle_root_internal_hex: merkleInternalHex,
    merkle_root_display_hex: merkleDisplayHex,
    block_time: blockTime,
  };
}
