/**
 * AER-1 Approval-Binding Profile v1 — chain checker.
 *
 * Implements the four-record chain from Brennan Zambo's profile draft v1
 * (offer -> acceptance -> execution -> handover packet) over ordinary AER-1
 * 0.4 records and committed {id, output_hash} citations.
 *
 * This is a verification-only surface. It proves that the records verify on
 * their own bytes, cite each other exactly, belong to the named parties and
 * job, and cover the same committed tool call. It does not prove the work was
 * correct, the price was right, the offer was wise, or that money moved.
 *
 * Outcome classes follow the profile:
 *   CHAIN VERIFIED              exit 0
 *   CHAIN VERIFICATION FAILED   exit 1  (bytes, citations, or record shape)
 *   REJECTED: <reason>          exit 2  (authentic records, uncovered chain)
 *
 * Canonical JSON rule: member names sorted, compact separators, UTF-8.
 * Hashes are "sha256:<hex>" over those exact bytes.
 */

import { createHash } from "node:crypto";

export const AER1_APPROVAL_BINDING_PROFILE = "aer1-approval-binding";
export const AER1_APPROVAL_BINDING_VERSION = "profile-1";
export const COREGUARD_DECISION_SCHEMA = "coreguard.authorization-decision/1";

const RECORD_ORDER = Object.freeze(["offer", "acceptance", "execution", "packet"]);
const RFC3339_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

export function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) throw new TypeError("only finite integers are supported");
    if (!Number.isSafeInteger(value)) throw new TypeError("unsafe integer");
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const pairs = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${pairs.join(",")}}`;
  }
  throw new TypeError(`unsupported JSON value: ${typeof value}`);
}

export function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

export function digest(data) {
  return `sha256:${sha256Hex(data)}`;
}

export function canonicalBytes(value) {
  return Buffer.from(canonicalJson(value), "utf8");
}

function parseTimestamp(value) {
  if (typeof value !== "string") return null;
  const m = RFC3339_RE.exec(value);
  if (!m) return null;
  const [, ys, mos, das, hs, mis, ss, fraction, zone] = m;
  const y = Number(ys), mo = Number(mos), da = Number(das);
  const h = Number(hs), mi = Number(mis), s = Number(ss);
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59 || s > 59) return null;
  const ms = fraction ? Number(fraction.padEnd(3, "0").slice(0, 3)) : 0;
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, da);
  date.setUTCHours(h, mi, s, ms);
  if (
    date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== da ||
    date.getUTCHours() !== h || date.getUTCMinutes() !== mi || date.getUTCSeconds() !== s
  ) return null;
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone[0] === "+" ? 1 : -1;
    const oh = Number(zone.slice(1, 3)), om = Number(zone.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    offsetMinutes = sign * (oh * 60 + om);
  }
  return date.getTime() - offsetMinutes * 60_000;
}

function decodeBase64Strict(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : null;
}

function payloadOf(record) {
  const bytes = decodeBase64Strict(record.canonical_bytes);
  if (bytes === null) return { ok: false, detail: "canonical_bytes is not strict base64" };
  let payload;
  try {
    payload = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    return { ok: false, detail: `canonical_bytes is not JSON: ${error.message}` };
  }
  if (!isObject(payload)) return { ok: false, detail: "committed payload is not an object" };
  let canonical;
  try {
    canonical = canonicalBytes(payload);
  } catch (error) {
    return { ok: false, detail: `committed payload is not canonicalizable: ${error.message}` };
  }
  if (!canonical.equals(bytes)) return { ok: false, detail: "committed payload bytes are not canonical JSON", payload };
  return { ok: true, payload, bytes };
}

function verifyRecord(name, record) {
  if (!isObject(record)) return { ok: false, detail: `${name} is not an object` };
  for (const key of ["id", "created_at", "provenance_class", "output_hash", "metadata_hash", "canonical_bytes", "input_hash", "receipt_schema_version", "tool"]) {
    if (!own(record, key)) return { ok: false, detail: `missing required member ${key}` };
  }
  if (typeof record.id !== "string" || record.id.length === 0) return { ok: false, detail: "id must be a non-empty string" };
  if (record.receipt_schema_version !== "0.4") return { ok: false, detail: "receipt_schema_version must be 0.4" };
  if (record.hash_algorithm !== undefined && record.hash_algorithm !== "sha256") return { ok: false, detail: "hash_algorithm must be sha256" };
  if (parseTimestamp(record.created_at) === null) return { ok: false, detail: "created_at is not a valid RFC 3339 timestamp" };
  if (!isObject(record.tool) || typeof record.tool.name !== "string" || record.tool.name.length === 0) {
    return { ok: false, detail: "tool must be an object with a non-empty name" };
  }
  if (typeof record.provenance_class !== "string" || record.provenance_class.length === 0) {
    return { ok: false, detail: "provenance_class must be a non-empty string" };
  }

  const decoded = payloadOf(record);
  if (!decoded.ok) return decoded;
  const { payload, bytes } = decoded;
  if (!isObject(payload.inputs)) return { ok: false, detail: "committed payload must carry an inputs object" };
  if (!isObject(payload.outputs)) return { ok: false, detail: "committed payload must carry an outputs object" };

  const outputOk = digest(bytes) === record.output_hash;
  const lengthOk = Number.isInteger(record.canonical_byte_length) && record.canonical_byte_length === bytes.length;
  let metadataOk = false;
  if (isObject(record.tool) && typeof record.created_at === "string" && typeof record.id === "string" && typeof record.provenance_class === "string") {
    try {
      metadataOk = digest(canonicalBytes({
        created_at: record.created_at,
        id: record.id,
        provenance_class: record.provenance_class,
        tool: record.tool,
      })) === record.metadata_hash;
    } catch {
      metadataOk = false;
    }
  }
  let inputOk = false;
  try {
    inputOk = digest(canonicalBytes(payload.inputs)) === record.input_hash;
  } catch {
    inputOk = false;
  }
  const detail = [
    `output_hash ${outputOk ? "recomputes" : "DOES NOT recompute"}`,
    `byte length ${lengthOk ? "matches" : "MISMATCH"}`,
    `metadata_hash ${metadataOk ? "recomputes" : "DOES NOT recompute"}`,
    `input_hash ${inputOk ? "recomputes" : "DOES NOT recompute"}`,
  ].join(", ");
  if (!(outputOk && lengthOk && metadataOk && inputOk)) return { ok: false, detail };
  return { ok: true, payload, bytes };
}

function cite(record) {
  return { id: record.id, output_hash: record.output_hash };
}

function sameJson(a, b) {
  if (a === undefined || b === undefined) return false;
  try {
    return canonicalBytes(a).equals(canonicalBytes(b));
  } catch {
    return false;
  }
}

function validToolCall(value) {
  return isObject(value) && typeof value.name === "string" && value.name.length > 0 &&
    isObject(value.arguments);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

/**
 * Bind a CoreGuard authorization decision record to the root of an approval
 * chain. The decision is the authority; the offer must be the exact tool call
 * the decision allowed, for the exact party the decision authorized, issued at
 * or after the decision. Fails closed on a labelled fixture or a `hold` verdict.
 *
 * `decisionInput` is the raw decision.json bytes (string, Buffer, Uint8Array).
 * The decision file bytes must be canonical JSON; its SHA-256 is the value an
 * AER-1 record cites as output_hash when it references this decision.
 */
export function verifyDecisionCoversOffer(decisionInput, offerRecord) {
  const done = (ok, detail, extra = {}) => Object.freeze({ ok, detail, ...extra });
  let bytes;
  if (typeof decisionInput === "string") bytes = Buffer.from(decisionInput, "utf8");
  else if (decisionInput instanceof Uint8Array) bytes = Buffer.from(decisionInput);
  else return done(false, "decision record bytes must be a string, Buffer, or Uint8Array");
  if (bytes.length === 0) return done(false, "decision record is empty");
  let decision;
  try {
    decision = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    return done(false, `decision record is not JSON: ${error.message}`);
  }
  if (!isObject(decision)) return done(false, "decision record is not a JSON object");
  try {
    if (!canonicalBytes(decision).equals(bytes)) return done(false, "decision record bytes are not canonical JSON");
  } catch (error) {
    return done(false, `decision record is not canonicalizable: ${error.message}`);
  }
  if (decision.schema !== COREGUARD_DECISION_SCHEMA) {
    return done(false, `decision schema is ${JSON.stringify(decision.schema)}, expected ${COREGUARD_DECISION_SCHEMA}`);
  }
  if (decision.kind !== "authorization_decision") {
    return done(false, `decision kind is ${JSON.stringify(decision.kind)}, expected authorization_decision`);
  }
  if (!nonEmptyString(decision.id)) return done(false, "decision id must be a non-empty string");
  if (!nonEmptyString(decision.issuer)) return done(false, "decision issuer must be a non-empty string");
  const decisionInstant = parseTimestamp(decision.created_at);
  if (decisionInstant === null) return done(false, "decision created_at is not a valid RFC 3339 timestamp");
  if (!nonEmptyString(decision.subject)) return done(false, "decision subject must be a non-empty string");
  if (decision.fixture === true) {
    return done(false, "decision record is labelled fixture:true; a fixture standing in for a decision is not an authority");
  }
  if (decision.verdict !== "allow") {
    return done(false, `decision verdict is ${JSON.stringify(decision.verdict)}, not allow`);
  }
  if (!validToolCall(decision.tool_call)) {
    return done(false, "decision tool_call must have a non-empty name and an arguments object");
  }
  if (!isObject(offerRecord)) return done(false, "offer record is missing");
  const offer = verifyRecord("offer", offerRecord);
  if (!offer.ok) return done(false, `offer record does not verify on its own bytes: ${offer.detail}`);
  const offerInputs = offer.payload.inputs;
  const offerInstant = parseTimestamp(offerRecord.created_at);
  if (offerInstant === null) return done(false, "offer created_at is not a valid RFC 3339 timestamp");
  if (decisionInstant > offerInstant) {
    return done(false, `decision created_at ${decision.created_at} is after offer created_at ${offerRecord.created_at}; authority must precede the offer`);
  }
  if (!validToolCall(offerInputs.tool_call)) {
    return done(false, "offer carries no valid committed tool_call (name and arguments object)");
  }
  if (!sameJson(decision.tool_call, offerInputs.tool_call)) {
    return done(false, `decision authorizes ${JSON.stringify(decision.tool_call)}, offer proposes ${JSON.stringify(offerInputs.tool_call)}`);
  }
  if (decision.subject !== offerInputs.to) {
    return done(false, `decision subject is ${JSON.stringify(decision.subject)}, offer counterparty is ${JSON.stringify(offerInputs.to)}; the decision must authorize the party the offer covers`);
  }
  const decisionOutputHash = digest(bytes);
  return done(
    true,
    `decision ${decision.id} (verdict allow) authorizes ${JSON.stringify(decision.tool_call)} for ${decision.subject}; decision output_hash ${decisionOutputHash}`,
    { decisionId: decision.id, decisionOutputHash },
  );
}

/**
 * Verify one approval-binding chain.
 *
 * `records` has optional members offer, acceptance, execution, packet, each an
 * ordinary AER-1 0.4 record object. Missing optional records are allowed only
 * where the profile allows them (refusal terminates at offer + acceptance; a
 * packet is never accepted without the execution it cites).
 */
export function verifyApprovalChain(records = {}, options = {}) {
  const checks = [];
  const failures = [];
  const rejections = [];
  const addCheck = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
    return Boolean(ok);
  };
  const fail = (name, detail) => {
    addCheck(name, false, detail);
    failures.push(`${name}: ${detail}`);
  };
  const reject = (name, detail, reason) => {
    addCheck(name, false, detail);
    rejections.push(reason);
  };
  const finish = () => {
    let outcome;
    let exitCode;
    if (failures.length > 0) {
      outcome = "CHAIN VERIFICATION FAILED";
      exitCode = 1;
    } else if (rejections.length > 0) {
      outcome = `REJECTED: ${rejections[0]}`;
      exitCode = 2;
    } else {
      outcome = "CHAIN VERIFIED";
      exitCode = 0;
    }
    return Object.freeze({
      profile: AER1_APPROVAL_BINDING_PROFILE,
      profileVersion: AER1_APPROVAL_BINDING_VERSION,
      outcome,
      exitCode,
      checks,
      failures,
      rejections,
    });
  };

  if (!isObject(records)) {
    fail("chain records load", "records must be an object");
    return finish();
  }
  const present = {};
  for (const name of RECORD_ORDER) {
    const value = records[name];
    if (value !== undefined && value !== null) present[name] = value;
  }
  if (!own(present, "offer") || !own(present, "acceptance")) {
    fail("chain files load", "offer and acceptance are required");
    return finish();
  }

  const verified = {};
  for (const name of RECORD_ORDER) {
    if (!own(present, name)) continue;
    const result = verifyRecord(name, present[name]);
    if (!addCheck(`${name} record verifies on its own bytes`, result.ok, result.ok ? "output_hash recomputes, byte length matches, metadata_hash recomputes, input_hash recomputes" : result.detail)) {
      failures.push(`${name} record does not verify on its own bytes`);
    } else {
      verified[name] = result.payload;
    }
  }
  if (failures.length > 0) return finish();

  // Optional CoreGuard decision authority: when decision bytes are supplied,
  // the decision must authorize exactly the offer's tool call and party.
  if (isObject(options) && options.decisionBytes !== undefined) {
    const binding = verifyDecisionCoversOffer(options.decisionBytes, present.offer);
    addCheck("CoreGuard decision authorizes this offer", binding.ok, binding.detail);
    if (!binding.ok) {
      failures.push(`CoreGuard decision does not authorize this offer: ${binding.detail}`);
      return finish();
    }
  }

  const offer = present.offer;
  const acceptance = present.acceptance;
  const offerPayload = verified.offer;
  const acceptancePayload = verified.acceptance;
  const offerInputs = offerPayload.inputs;
  const offerOutputs = offerPayload.outputs;
  const acceptanceInputs = acceptancePayload.inputs;
  const acceptanceOutputs = acceptancePayload.outputs;

  const offerCite = cite(offer);
  const acceptanceCite = cite(acceptance);

  // Citation integrity: both copies on the acceptance must name this exact offer.
  const citedIn = acceptanceInputs.offer;
  const citedOut = acceptanceOutputs.offer;
  addCheck(
    "acceptance cites the offer by id and output_hash",
    sameJson(citedIn, offerCite) && sameJson(citedOut, offerCite),
    `acceptance carries ${JSON.stringify(citedOut)}, offer recomputes to ${JSON.stringify(offerCite)}`,
  ) || failures.push("acceptance citation does not match the offer record");

  // Party consistency: the responder is the counterparty the offer named.
  const namedTo = offerInputs.to;
  const responder = acceptanceInputs.responder;
  if (!nonEmptyString(namedTo) || !nonEmptyString(responder)) {
    addCheck("acceptance responder is the counterparty the offer named", false, `offer names ${JSON.stringify(namedTo)}, acceptance responder is ${JSON.stringify(responder)}`);
    failures.push("offer or acceptance party identifier is missing");
  } else if (responder !== namedTo) {
    reject(
      "acceptance responder is the counterparty the offer named",
      `offer names ${namedTo}, acceptance responder is ${responder}`,
      `acceptance responder ${responder} is not the counterparty the offer named (${namedTo})`,
    );
  } else {
    addCheck("acceptance responder is the counterparty the offer named", true, `offer names ${namedTo}, acceptance responder is ${responder}`);
  }

  // Job identity: all records in the chain must name one job.
  const jobId = offerInputs.job_id;
  const jobIds = [
    ["offer.inputs.job_id", offerInputs.job_id],
    ["offer.outputs.job_id", offerOutputs.job_id],
    ["acceptance.outputs.job_id", acceptanceOutputs.job_id],
  ];
  if (own(verified, "execution")) jobIds.push(["execution.outputs.job_id", verified.execution.outputs.job_id]);
  if (own(verified, "packet")) {
    jobIds.push(["packet.inputs.job_id", verified.packet.inputs.job_id]);
    jobIds.push(["packet.outputs.delivered.job_id", isObject(verified.packet.outputs.delivered) ? verified.packet.outputs.delivered.job_id : undefined]);
  }
  if (!nonEmptyString(jobId) || jobIds.some(([, value]) => value !== jobId)) {
    reject(
      "records agree on one job_id",
      jobIds.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(", "),
      "records do not share one job_id",
    );
  } else {
    addCheck("records agree on one job_id", true, `all records carry ${jobId}`);
  }

  // Verdict and terminal refusal behavior.
  const verdict = acceptanceOutputs.verdict;
  const reason = acceptanceOutputs.reason;
  if (verdict === "refused") {
    if (!nonEmptyString(reason)) {
      fail("acceptance refusal records a reason", `offer refusal has no non-empty outputs.reason (got ${JSON.stringify(reason)})`);
    } else {
      addCheck("acceptance verdict", true, `refused, reason recorded: ${JSON.stringify(reason)}`);
      if (own(verified, "execution") || own(verified, "packet")) {
        reject(
          "refusal covers no execution or packet",
          "an execution or packet cites a refused acceptance",
          "an execution or packet cites a refused acceptance; a refusal covers no work",
        );
      } else {
        reject(
          "acceptance verdict",
          `refused: ${reason}`,
          `offer refused by the counterparty: ${reason}`,
        );
      }
    }
  } else if (verdict !== "accepted") {
    reject(
      "acceptance verdict",
      `verdict is ${JSON.stringify(verdict)}, not accepted or refused`,
      `acceptance verdict is ${JSON.stringify(verdict)}, not accepted`,
    );
  } else {
    addCheck("acceptance verdict", true, "accepted");
  }

  // Packet without execution is a dangling citation, not a verified chain.
  if (own(verified, "packet") && !own(verified, "execution")) {
    fail("packet has its execution record", "packet presented without execution");
  }

  if (own(verified, "execution") && verdict === "accepted") {
    const execution = present.execution;
    const executionPayload = verified.execution;
    const executionInputs = executionPayload.inputs;
    const executionOutputs = executionPayload.outputs;
    const executionCite = cite(execution);

    if (!sameJson(executionInputs.acceptance, acceptanceCite)) {
      fail(
        "execution cites the acceptance by id and output_hash",
        `execution carries ${JSON.stringify(executionInputs.acceptance)}, acceptance recomputes to ${JSON.stringify(acceptanceCite)}`,
      );
    } else {
      addCheck("execution cites the acceptance by id and output_hash", true, `execution carries ${JSON.stringify(acceptanceCite)}, acceptance recomputes to ${JSON.stringify(acceptanceCite)}`);
    }

    const allowedExecutor = own(acceptanceOutputs, "executor") ? acceptanceOutputs.executor : namedTo;
    const executor = executionInputs.executor;
    if (!nonEmptyString(allowedExecutor)) {
      fail("executor is the accepting counterparty", `acceptance names an invalid executor ${JSON.stringify(allowedExecutor)}`);
    } else if (!nonEmptyString(executor) || executor !== allowedExecutor) {
      reject(
        "executor is the accepting counterparty",
        `executor is ${JSON.stringify(executor)}, acceptance covers ${JSON.stringify(allowedExecutor)}`,
        `executor ${JSON.stringify(executor)} is not the party the acceptance covers (${allowedExecutor})`,
      );
    } else {
      addCheck("executor is the accepting counterparty", true, `executor is ${executor}, acceptance covers ${allowedExecutor}`);
    }

    const proposed = offerInputs.tool_call;
    const ran = executionInputs.tool_call;
    if (!validToolCall(proposed) || !validToolCall(ran)) {
      fail(
        "the executed tool call is the proposed tool call (coverage)",
        `offer tool_call=${JSON.stringify(proposed)}, execution tool_call=${JSON.stringify(ran)} (both must be objects with a name and an arguments object)`,
      );
    } else if (!sameJson(ran, proposed)) {
      reject(
        "the executed tool call is the proposed tool call (coverage)",
        `offer proposed ${JSON.stringify(proposed)}, execution ran ${JSON.stringify(ran)}`,
        "the execution is for a job the acceptance never covered",
      );
    } else {
      addCheck("the executed tool call is the proposed tool call (coverage)", true, `offer proposed ${JSON.stringify(proposed)}, execution ran ${JSON.stringify(ran)}`);
    }

    if (own(verified, "packet")) {
      const packet = present.packet;
      const packetPayload = verified.packet;
      const packetInputs = packetPayload.inputs;
      const packetOutputs = packetPayload.outputs;
      const citationsOk =
        sameJson(packetInputs.offer, offerCite) &&
        sameJson(packetInputs.acceptance, acceptanceCite) &&
        sameJson(packetInputs.execution_receipt, executionCite);
      if (!citationsOk) {
        fail(
          "packet cites offer, acceptance and execution by id and output_hash",
          `packet inputs carry offer ${JSON.stringify(packetInputs.offer)}, acceptance ${JSON.stringify(packetInputs.acceptance)}, execution ${JSON.stringify(packetInputs.execution_receipt)}`,
        );
      } else {
        addCheck(
          "packet cites offer, acceptance and execution by id and output_hash",
          true,
          `packet inputs carry offer ${JSON.stringify(offerCite)}, acceptance ${JSON.stringify(acceptanceCite)}, execution ${JSON.stringify(executionCite)}`,
        );
      }
      const deliveredResult = isObject(packetOutputs.delivered) ? packetOutputs.delivered.result : undefined;
      if (!sameJson(deliveredResult, executionOutputs.result)) {
        fail(
          "packet delivered result is the execution result",
          "delivered result in packet differs from the execution record's committed result",
        );
      } else {
        addCheck("packet delivered result is the execution result", true, "delivered result in packet compared with the execution record's committed result");
      }
    }
  }

  // Order: timestamps are checked for form and order, never truth.
  const times = [];
  let orderFormOk = true;
  for (const name of RECORD_ORDER) {
    if (!own(present, name)) continue;
    const parsed = parseTimestamp(present[name].created_at);
    if (parsed === null) orderFormOk = false;
    else times.push([name, parsed, present[name].created_at]);
  }
  const ordered = orderFormOk && times.every((entry, index) => index === 0 || entry[1] >= times[index - 1][1]);
  if (!ordered) {
    reject(
      "created_at order along the chain",
      `order is ${times.map(([, , value]) => value).join(", ")}`,
      "records are out of order along the chain",
    );
  } else {
    addCheck("created_at order along the chain", true, `order is ${times.map(([, , value]) => value).join(", ")}`);
  }

  return finish();
}

export function verifyVectorDirectory(records, expectedOutcome = null) {
  const report = verifyApprovalChain(records);
  let expectedMatches = null;
  if (typeof expectedOutcome === "string") {
    expectedMatches = expectedOutcome === "REJECTED"
      ? report.outcome.startsWith("REJECTED:")
      : report.outcome === expectedOutcome;
  }
  return Object.freeze({ ...report, expectedOutcome, expectedMatches });
}
