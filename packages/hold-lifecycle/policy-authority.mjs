import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";

export const HOLD_POLICY_VERSION = "CG-HOLD/POLICY/1";
export const HOLD_DECISION_DOMAIN = "CGEP/1:HOLD_DECISION";
export const HOLD_DECISION_ACTIONS = Object.freeze(["RELEASE", "HOLD", "DENY", "ESCALATE"]);

function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function isStr(v) { return typeof v === "string" && v.length > 0; }
function iso(v) { return isStr(v) && !Number.isNaN(Date.parse(v)); }

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
export function sha256Hex(input) { return createHash("sha256").update(input).digest("hex"); }
export function digestObject(obj) { return "sha256:" + sha256Hex(canonicalJson(obj)); }
export function actionHash(action) { return digestObject(action ?? null); }

function normalizeRole(role) {
  if (role === "OWNER" || role === "BACKUP" || role === "ESCALATION") return role;
  return null;
}

export function createPolicySnapshot({
  holdId,
  action,
  policy,
  createdAt,
  issuerId = "coreguard-reference",
}) {
  if (!isStr(holdId)) throw new TypeError("holdId required");
  if (!isObj(policy)) throw new TypeError("policy object required");
  if (!iso(createdAt)) throw new TypeError("createdAt ISO required");
  const normalized = {
    version: HOLD_POLICY_VERSION,
    holdId,
    actionHash: actionHash(action),
    createdAt,
    issuerId,
    policy: {
      quorum: policy.quorum || { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }] },
      // default: OWNER may release alone if policy says so; disagreement rule explicit
      disagreementRule: policy.disagreementRule || "HOLD_ON_CONFLICT",
      allowRoles: Array.isArray(policy.allowRoles) && policy.allowRoles.length ? policy.allowRoles : ["OWNER", "BACKUP"],
      escalationRoles: Array.isArray(policy.escalationRoles) ? policy.escalationRoles : ["ESCALATION"],
      expiresAt: policy.expiresAt ?? null,
    },
  };
  const snapshotDigest = digestObject(normalized);
  return { ...normalized, snapshotDigest };
}

export function signHoldDecision({
  holdId,
  actionHash: aHash,
  policySnapshotDigest,
  actorId,
  role,
  keyId,
  privateKeyPem,
  decision,
  reason,
  issuedAt,
  expiresAt,
}) {
  if (!isStr(holdId) || !isStr(aHash) || !isStr(policySnapshotDigest)) throw new TypeError("holdId/actionHash/policySnapshotDigest required");
  if (!isStr(actorId) || !isStr(keyId) || !isStr(privateKeyPem)) throw new TypeError("actor/key required");
  const normRole = normalizeRole(role);
  if (!normRole) throw new TypeError("invalid role");
  if (!HOLD_DECISION_ACTIONS.includes(decision)) throw new TypeError("invalid decision");
  if (!isStr(reason)) throw new TypeError("reason required");
  if (!iso(issuedAt) || !iso(expiresAt) || Date.parse(expiresAt) <= Date.parse(issuedAt)) throw new TypeError("invalid validity window");
  const payload = {
    domain: HOLD_DECISION_DOMAIN,
    version: HOLD_POLICY_VERSION,
    holdId, actionHash: aHash, policySnapshotDigest,
    actorId, role: normRole, keyId, decision, reason, issuedAt, expiresAt,
  };
  const decisionDigest = digestObject(payload);
  const priv = createPrivateKey(privateKeyPem);
  if (priv.asymmetricKeyType !== "ed25519") throw new TypeError("ed25519 private key required");
  const sig = edSign(null, Buffer.from(decisionDigest, "utf8"), priv).toString("hex");
  return { ...payload, decisionDigest, signature: sig };
}

export function verifyHoldDecision(decision, { publicKeyPem, now }) {
  if (!isObj(decision)) return { ok: false, code: "INVALID_DECISION" };
  for (const f of ["domain","version","holdId","actionHash","policySnapshotDigest","actorId","role","keyId","decision","reason","issuedAt","expiresAt","decisionDigest","signature"]) {
    if (!isStr(decision[f])) return { ok: false, code: "INVALID_DECISION" };
  }
  if (decision.domain !== HOLD_DECISION_DOMAIN || decision.version !== HOLD_POLICY_VERSION) return { ok: false, code: "INVALID_DECISION" };
  if (!normalizeRole(decision.role)) return { ok: false, code: "INVALID_DECISION" };
  if (!HOLD_DECISION_ACTIONS.includes(decision.decision)) return { ok: false, code: "INVALID_DECISION" };
  if (!iso(decision.issuedAt) || !iso(decision.expiresAt) || Date.parse(decision.expiresAt) <= Date.parse(decision.issuedAt)) return { ok: false, code: "INVALID_APPROVAL" };
  const nowMs = Date.parse(now);
  if (Number.isNaN(nowMs)) return { ok: false, code: "INVALID_NOW" };
  if (Date.parse(decision.issuedAt) > nowMs + 60_000) return { ok: false, code: "INVALID_APPROVAL" };
  if (Date.parse(decision.expiresAt) <= nowMs) return { ok: false, code: "APPROVAL_EXPIRED" };
  const { signature, decisionDigest, ...rest } = decision;
  const expected = digestObject(rest);
  if (expected !== decisionDigest) return { ok: false, code: "INVALID_DECISION_DIGEST" };
  if (!/^[0-9a-fA-F]{128}$/.test(signature)) return { ok: false, code: "INVALID_APPROVAL_SIGNATURE" };
  let pub;
  try { pub = createPublicKey(publicKeyPem); } catch { return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED" }; }
  if (pub.asymmetricKeyType !== "ed25519") return { ok: false, code: "HOLD_AUTHORITY_UNCONFIGURED" };
  let valid = false;
  try { valid = edVerify(null, Buffer.from(decisionDigest, "utf8"), pub, Buffer.from(signature, "hex")); } catch { valid = false; }
  if (!valid) return { ok: false, code: "INVALID_APPROVAL_SIGNATURE" };
  return { ok: true, code: "OK" };
}

function event(type, payload) {
  return { type, at: payload.at || null, ...payload };
}

export function evaluateHoldDecisions({ policySnapshot, decisions, keyRegistry, now }) {
  if (!isObj(policySnapshot) || !isStr(policySnapshot.snapshotDigest)) return { ok:false, code:"INVALID_POLICY_SNAPSHOT" };
  if (!Array.isArray(decisions)) return { ok:false, code:"INVALID_DECISIONS" };
  if (!isObj(keyRegistry)) return { ok:false, code:"INVALID_KEY_REGISTRY" };
  if (!iso(now)) return { ok:false, code:"INVALID_NOW" };

  const events = [];
  const accepted = [];
  const rejected = [];

  // verify/bind each decision
  for (const d of decisions) {
    if (!isObj(d)) { rejected.push({ code:"INVALID_DECISION", decision:d }); continue; }
    if (d.holdId !== policySnapshot.holdId) { rejected.push({ code:"HOLD_ID_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (d.actionHash !== policySnapshot.actionHash) { rejected.push({ code:"ACTION_HASH_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (d.policySnapshotDigest !== policySnapshot.snapshotDigest) { rejected.push({ code:"POLICY_SNAPSHOT_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (!policySnapshot.policy.allowRoles.includes(d.role) && !policySnapshot.policy.escalationRoles.includes(d.role)) {
      rejected.push({ code:"UNAUTHORIZED_ACTOR", actorId:d.actorId, role:d.role }); continue;
    }
    const regKey = keyRegistry[`${d.role}:${d.actorId}:${d.keyId}`] || keyRegistry[`${d.actorId}:${d.keyId}`];
    if (!regKey || regKey.status !== "ACTIVE") { rejected.push({ code: regKey ? "HOLD_KEY_REVOKED" : "UNKNOWN_KEY", actorId:d.actorId, keyId:d.keyId }); continue; }
    const v = verifyHoldDecision(d, { publicKeyPem: regKey.publicKeyPem, now });
    if (!v.ok) { rejected.push({ code:v.code, actorId:d.actorId, keyId:d.keyId }); continue; }
    accepted.push(d);
    events.push(event("DECISION_ACCEPTED", { at: now, holdId:d.holdId, actionHash:d.actionHash, policySnapshotDigest:d.policySnapshotDigest, actorId:d.actorId, role:d.role, keyId:d.keyId, decision:d.decision, reason:d.reason, decisionDigest:d.decisionDigest }));
  }

  // conflict detection: any RELEASE vs HOLD/DENY on same hold/action/policy
  const releases = accepted.filter(d => d.decision === "RELEASE");
  const blocks = accepted.filter(d => d.decision === "HOLD" || d.decision === "DENY");
  const escalations = accepted.filter(d => d.decision === "ESCALATE");

  if (releases.length > 0 && blocks.length > 0) {
    events.push(event("DISAGREEMENT_RECORDED", {
      at: now,
      holdId: policySnapshot.holdId,
      actionHash: policySnapshot.actionHash,
      policySnapshotDigest: policySnapshot.snapshotDigest,
      releaseDecisionDigests: releases.map(d=>d.decisionDigest),
      blockingDecisionDigests: blocks.map(d=>d.decisionDigest),
      rule: policySnapshot.policy.disagreementRule,
    }));
    // fail closed by default
    return {
      ok: true,
      state: "HOLD",
      code: "POLICY_CONFLICT",
      releaseAuthorized: false,
      acceptedCount: accepted.length,
      rejected,
      events,
      evidence: { releases, blocks, escalations },
    };
  }

  // evaluate quorum for RELEASE
  const quorum = policySnapshot.policy.quorum || { type:"ROLE_THRESHOLD", required:[{role:"OWNER",count:1}] };
  const reqs = Array.isArray(quorum.required) ? quorum.required : [{role:"OWNER",count:1}];
  let quorumMet = true;
  for (const req of reqs) {
    const count = releases.filter(d => d.role === req.role).length;
    if (count < (req.count || 1)) quorumMet = false;
  }

  if (releases.length > 0 && quorumMet && blocks.length === 0) {
    events.push(event("QUORUM_SATISFIED", { at: now, holdId: policySnapshot.holdId, actionHash: policySnapshot.actionHash, policySnapshotDigest: policySnapshot.snapshotDigest, releaseDecisionDigests: releases.map(d=>d.decisionDigest) }));
    return { ok:true, state:"RELEASE_AUTHORIZED", code:"QUORUM_SATISFIED", releaseAuthorized:true, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
  }

  if (escalations.length > 0 && releases.length === 0) {
    events.push(event("ESCALATION_RECORDED", { at: now, holdId: policySnapshot.holdId, actionHash: policySnapshot.actionHash, policySnapshotDigest: policySnapshot.snapshotDigest, escalationDecisionDigests: escalations.map(d=>d.decisionDigest) }));
    return { ok:true, state:"ESCALATED", code:"ESCALATION_REQUIRED", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
  }

  // no quorum / no decision / blocks only
  if (blocks.length > 0 && releases.length === 0) {
    return { ok:true, state:"HOLD", code:"HOLD_BLOCKED", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
  }

  return { ok:true, state:"HOLD", code:"QUORUM_NOT_MET", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
}
