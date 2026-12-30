import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign as edSign, verify as edVerify } from "node:crypto";
import { DEFAULT_WITNESS_TOLERANCE_MS, parseInstantValue, validateTimeWitness } from "./temporal-assurance.mjs";

export const HOLD_POLICY_VERSION = "CG-HOLD/POLICY/1";
export const HOLD_DECISION_DOMAIN = "CGEP/1:HOLD_DECISION";
export const HOLD_POLICY_ISSUER_DOMAIN = "CGEP/1:HOLD_POLICY_ISSUER";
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
export function keyFingerprint(publicKeyPem) {
  const pub = createPublicKey(publicKeyPem);
  return "sha256:" + sha256Hex(pub.export({ type: "spki", format: "der" }));
}

function normalizeRole(role) {
  if (role === "OWNER" || role === "BACKUP" || role === "ESCALATION") return role;
  return null;
}

function originalQuorumThreshold(quorum) {
  const reqs = Array.isArray(quorum?.required) ? quorum.required : [{ role: "OWNER", count: 1 }];
  let total = 0;
  for (const req of reqs) {
    const count = Number.isInteger(req?.count) && req.count > 0 ? req.count : 1;
    total += count;
  }
  return total;
}

function normalizeOriginalAuthority(policy) {
  const raw = isObj(policy.originalAuthority) ? policy.originalAuthority : {};
  const ownerId = raw.ownerId ?? policy.ownerId ?? null;
  const backupOwnerId = raw.backupOwnerId ?? policy.backupOwnerId ?? null;
  const ownerKeyId = raw.ownerKeyId ?? policy.ownerKeyId ?? null;
  const backupKeyId = raw.backupKeyId ?? policy.backupKeyId ?? null;
  for (const [name, value] of [["ownerId", ownerId], ["backupOwnerId", backupOwnerId], ["ownerKeyId", ownerKeyId], ["backupKeyId", backupKeyId]]) {
    if (value !== null && !isStr(value)) throw new TypeError(`originalAuthority.${name} must be a non-empty string or null`);
  }
  if (ownerId === null && backupOwnerId === null && ownerKeyId === null && backupKeyId === null) return null;
  return { ownerId, backupOwnerId, ownerKeyId, backupKeyId };
}

function normalizeEscalationQuorum(raw, { policy, createdAt, originalAuthority }) {
  if (raw === null || raw === undefined) return null;
  if (!isObj(raw)) throw new TypeError("escalationQuorum must be an object");
  if (!originalAuthority || !isStr(originalAuthority.ownerId) || !isStr(originalAuthority.backupOwnerId)) {
    throw new TypeError("escalationQuorum requires frozen originalAuthority.ownerId and originalAuthority.backupOwnerId");
  }
  const rawMembers = raw.members ?? raw.of ?? raw.approvers;
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) {
    throw new TypeError("escalationQuorum.members must be a non-empty array");
  }
  const members = [];
  const actorIds = new Set();
  const keyIds = new Set();
  for (const [index, member] of rawMembers.entries()) {
    let actorId;
    let keyId = null;
    if (typeof member === "string") {
      actorId = member;
    } else if (isObj(member)) {
      actorId = member.actorId;
      keyId = member.keyId ?? null;
      if (member.role !== undefined && member.role !== "ESCALATION") {
        throw new TypeError(`escalationQuorum.members[${index}].role must be ESCALATION`);
      }
    } else {
      throw new TypeError(`escalationQuorum.members[${index}] must be an actorId or member object`);
    }
    if (!isStr(actorId)) throw new TypeError(`escalationQuorum.members[${index}].actorId is required`);
    if (keyId !== null && !isStr(keyId)) throw new TypeError(`escalationQuorum.members[${index}].keyId must be a non-empty string or null`);
    if (actorIds.has(actorId)) throw new TypeError("escalationQuorum members must be unique");
    if (actorId === originalAuthority.ownerId || actorId === originalAuthority.backupOwnerId) {
      throw new TypeError("escalationQuorum must share no members with the original owner/backup pair");
    }
    if (keyId !== null) {
      if (keyIds.has(keyId)) throw new TypeError("escalationQuorum signing keys must be unique");
      if (keyId === originalAuthority.ownerKeyId || keyId === originalAuthority.backupKeyId) {
        throw new TypeError("escalationQuorum must use keys independent of the original owner/backup pair");
      }
      keyIds.add(keyId);
    }
    actorIds.add(actorId);
    members.push({ actorId, keyId });
  }

  const required = raw.required ?? raw.threshold ?? raw.count;
  if (!Number.isInteger(required) || required <= 0) {
    throw new TypeError("escalationQuorum.required must be a positive integer");
  }
  const originalThreshold = originalQuorumThreshold(policy.quorum);
  if (required <= originalThreshold) {
    throw new TypeError("escalationQuorum.required must be strictly higher than the original policy threshold");
  }
  if (required > members.length) {
    throw new TypeError("escalationQuorum.required cannot exceed the frozen member count");
  }
  const expiresAt = raw.expiresAt ?? raw.deadline ?? policy.escalationExpiresAt ?? null;
  if (!iso(expiresAt)) throw new TypeError("escalationQuorum.expiresAt ISO instant required");
  if (Date.parse(expiresAt) <= Date.parse(createdAt)) {
    throw new TypeError("escalationQuorum.expiresAt must be after snapshot createdAt");
  }
  if (policy.expiresAt !== null && policy.expiresAt !== undefined && !iso(policy.expiresAt)) {
    throw new TypeError("policy.expiresAt must be an ISO instant or null");
  }
  return { required, members, expiresAt };
}

export function signPolicySnapshotIssuer({ snapshotDigest, holdId, actionHash, actorId, keyId, privateKeyPem, issuedAt, expiresAt = null }) {
  if (!isStr(snapshotDigest) || !isStr(holdId) || !isStr(actionHash) || !isStr(actorId) || !isStr(keyId) || !isStr(privateKeyPem) || !iso(issuedAt)) {
    throw new TypeError("signPolicySnapshotIssuer requires snapshotDigest, holdId, actionHash, actorId, keyId, privateKeyPem, issuedAt");
  }
  if (expiresAt !== null && !iso(expiresAt)) throw new TypeError("issuer expiresAt must be ISO instant or null");
  const priv = createPrivateKey(privateKeyPem);
  if (priv.asymmetricKeyType !== "ed25519") throw new TypeError("policy issuer key must be ed25519");
  const payload = {
    domain: HOLD_POLICY_ISSUER_DOMAIN,
    snapshotDigest, holdId, actionHash, actorId, keyId, issuedAt, expiresAt,
  };
  const issuerDigest = digestObject(payload);
  const signature = edSign(null, Buffer.from(issuerDigest, "utf8"), priv).toString("hex");
  return { domain: HOLD_POLICY_ISSUER_DOMAIN, actorId, keyId, issuedAt, expiresAt, issuerDigest, signature };
}

export function verifyPolicySnapshotIssuer(snapshot, { publicKeyPem, now } = {}) {
  if (!isObj(snapshot) || !isObj(snapshot.issuer)) return { ok:false, code:"MISSING_POLICY_ISSUER_SIGNATURE" };
  const iss = snapshot.issuer;
  if (iss.domain !== HOLD_POLICY_ISSUER_DOMAIN) return { ok:false, code:"INVALID_ISSUER_DOMAIN" };
  for (const f of ["actorId","keyId","issuedAt","issuerDigest","signature"]) {
    if (!isStr(iss[f])) return { ok:false, code:"MISSING_ISSUER_FIELD" };
  }
  if (iss.expiresAt !== null && iss.expiresAt !== undefined && !iso(iss.expiresAt)) return { ok:false, code:"INVALID_ISSUER_EXPIRY" };
  const payload = {
    domain: HOLD_POLICY_ISSUER_DOMAIN,
    snapshotDigest: snapshot.snapshotDigest,
    holdId: snapshot.holdId,
    actionHash: snapshot.actionHash,
    actorId: iss.actorId,
    keyId: iss.keyId,
    issuedAt: iss.issuedAt,
    expiresAt: iss.expiresAt ?? null,
  };
  const recomputed = digestObject(payload);
  if (recomputed !== iss.issuerDigest) return { ok:false, code:"ISSUER_DIGEST_MISMATCH" };
  if (!isStr(publicKeyPem)) return { ok:false, code:"UNKNOWN_ISSUER_KEY" };
  const nowParsed = parseInstantValue(now);
  if (!nowParsed.ok) return { ok:false, code:"INVALID_NOW" };
  const nowMs = nowParsed.ms;
  if (Date.parse(iss.issuedAt) > nowMs + 60_000) return { ok:false, code:"ISSUER_NOT_YET_VALID" };
  if (iss.expiresAt && Date.parse(iss.expiresAt) <= nowMs) return { ok:false, code:"ISSUER_SIGNATURE_EXPIRED" };
  let pub;
  try { pub = createPublicKey(publicKeyPem); } catch { return { ok:false, code:"UNKNOWN_ISSUER_KEY" }; }
  if (pub.asymmetricKeyType !== "ed25519") return { ok:false, code:"UNKNOWN_ISSUER_KEY" };
  let valid = false;
  try { valid = edVerify(null, Buffer.from(iss.issuerDigest, "utf8"), pub, Buffer.from(iss.signature, "hex")); } catch { valid = false; }
  if (!valid) return { ok:false, code:"INVALID_POLICY_ISSUER_SIGNATURE" };
  return { ok:true, code:"OK" };
}

export function createPolicySnapshot({
  holdId,
  action,
  policy,
  createdAt,
  issuerId = "coreguard-reference",
  issuer = null,
}) {
  if (!isStr(holdId)) throw new TypeError("holdId required");
  if (!isObj(policy)) throw new TypeError("policy object required");
  if (!iso(createdAt)) throw new TypeError("createdAt ISO required");
  const quorum = policy.quorum || { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }] };
  const originalAuthority = normalizeOriginalAuthority(policy);
  const escalationQuorum = normalizeEscalationQuorum(
    policy.escalationQuorum ?? policy.escalation ?? null,
    { policy: { ...policy, quorum }, createdAt, originalAuthority }
  );
  const policyExpiresAt = policy.expiresAt ?? null;
  if (policyExpiresAt !== null && !iso(policyExpiresAt)) {
    throw new TypeError("policy.expiresAt must be an ISO instant or null");
  }
  if (policyExpiresAt !== null && Date.parse(policyExpiresAt) <= Date.parse(createdAt)) {
    throw new TypeError("policy.expiresAt must be after snapshot createdAt");
  }
  const normalized = {
    version: HOLD_POLICY_VERSION,
    holdId,
    actionHash: actionHash(action),
    createdAt,
    issuerId,
    policy: {
      quorum,
      // default: OWNER may release alone if policy says so; disagreement rule explicit
      disagreementRule: policy.disagreementRule || "HOLD_ON_CONFLICT",
      allowRoles: Array.isArray(policy.allowRoles) && policy.allowRoles.length ? policy.allowRoles : ["OWNER", "BACKUP"],
      escalationRoles: Array.isArray(policy.escalationRoles) ? policy.escalationRoles : ["ESCALATION"],
      expiresAt: policyExpiresAt,
      originalAuthority,
      escalationQuorum,
      // CS-005: when true, OWNER and BACKUP seats must use distinct actors
      // and distinct public keys. Off by default for compatibility; policy
      // authors that intend independent principals set it at creation.
      requireIndependentRoles: policy.requireIndependentRoles === true,
    },
  };
  const snapshotDigest = digestObject(normalized);
  const snapshot = { ...normalized, snapshotDigest };
  if (issuer) {
    snapshot.issuer = signPolicySnapshotIssuer({
      snapshotDigest,
      holdId: snapshot.holdId,
      actionHash: snapshot.actionHash,
      actorId: issuer.actorId,
      keyId: issuer.keyId,
      privateKeyPem: issuer.privateKeyPem,
      issuedAt: issuer.issuedAt || createdAt,
      expiresAt: issuer.expiresAt ?? null,
    });
  }
  return snapshot;
}

export function verifyPolicySnapshot(policySnapshot) {
  if (!isObj(policySnapshot)) return { ok: false, code: "INVALID_POLICY_SNAPSHOT" };
  if (
    policySnapshot.version !== HOLD_POLICY_VERSION ||
    !isStr(policySnapshot.holdId) ||
    !isStr(policySnapshot.actionHash) ||
    !iso(policySnapshot.createdAt) ||
    !isStr(policySnapshot.issuerId) ||
    !isObj(policySnapshot.policy) ||
    !isStr(policySnapshot.snapshotDigest)
  ) {
    return { ok: false, code: "INVALID_POLICY_SNAPSHOT" };
  }
  const { snapshotDigest, issuer: _issuer, ...body } = policySnapshot;
  if (digestObject(body) !== snapshotDigest) return { ok: false, code: "POLICY_SNAPSHOT_TAMPERED" };

  const policy = policySnapshot.policy;
  if (
    !isObj(policy.quorum) ||
    !Array.isArray(policy.quorum.required) ||
    !Array.isArray(policy.allowRoles) ||
    !Array.isArray(policy.escalationRoles)
  ) {
    return { ok: false, code: "INVALID_POLICY_SNAPSHOT" };
  }
  if (policy.expiresAt !== null && policy.expiresAt !== undefined) {
    if (!iso(policy.expiresAt) || Date.parse(policy.expiresAt) <= Date.parse(policySnapshot.createdAt)) {
      return { ok: false, code: "INVALID_POLICY_SNAPSHOT" };
    }
  }
  if (policy.escalationQuorum !== null && policy.escalationQuorum !== undefined) {
    const eq = policy.escalationQuorum;
    if (!isObj(eq) || !Array.isArray(eq.members) || !Number.isInteger(eq.required) || !iso(eq.expiresAt)) {
      return { ok: false, code: "INVALID_ESCALATION_POLICY" };
    }
    if (eq.required <= originalQuorumThreshold(policy.quorum)) {
      return { ok: false, code: "ESCALATION_THRESHOLD_NOT_HIGHER" };
    }
    if (eq.required > eq.members.length) return { ok: false, code: "INVALID_ESCALATION_POLICY" };
    if (Date.parse(eq.expiresAt) <= Date.parse(policySnapshot.createdAt)) {
      return { ok: false, code: "INVALID_ESCALATION_POLICY" };
    }
    const original = policy.originalAuthority;
    if (!isObj(original) || !isStr(original.ownerId) || !isStr(original.backupOwnerId)) {
      return { ok: false, code: "INVALID_ESCALATION_POLICY" };
    }
    const actors = new Set();
    const keys = new Set();
    for (const member of eq.members) {
      if (!isObj(member) || !isStr(member.actorId) || (member.keyId !== null && member.keyId !== undefined && !isStr(member.keyId))) {
        return { ok: false, code: "INVALID_ESCALATION_POLICY" };
      }
      if (actors.has(member.actorId)) return { ok: false, code: "INVALID_ESCALATION_POLICY" };
      if (member.actorId === original.ownerId || member.actorId === original.backupOwnerId) {
        return { ok: false, code: "ESCALATION_NOT_INDEPENDENT" };
      }
      if (member.keyId) {
        if (keys.has(member.keyId)) return { ok: false, code: "ESCALATION_NOT_INDEPENDENT" };
        if (member.keyId === original.ownerKeyId || member.keyId === original.backupKeyId) {
          return { ok: false, code: "ESCALATION_NOT_INDEPENDENT" };
        }
        keys.add(member.keyId);
      }
      actors.add(member.actorId);
    }
  }
  return { ok: true, code: "OK" };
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
  const nowParsed = parseInstantValue(now);
  if (!nowParsed.ok) return { ok: false, code: "INVALID_NOW" };
  const nowMs = nowParsed.ms;
  const issuedParsed = parseInstantValue(decision.issuedAt);
  const expiresParsed = parseInstantValue(decision.expiresAt);
  if (!issuedParsed.ok || !expiresParsed.ok || expiresParsed.ms <= issuedParsed.ms) return { ok: false, code: "INVALID_APPROVAL" };
  if (issuedParsed.ms > nowMs + 60_000) return { ok: false, code: "INVALID_APPROVAL" };
  if (expiresParsed.ms <= nowMs) return { ok: false, code: "APPROVAL_EXPIRED" };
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

function evaluateConflictEscalation({
  policySnapshot,
  now,
  events,
  rejected,
  accepted,
  releases,
  blocks,
  escalations,
  escalationVotes,
  disagreement,
  timeEvidence = null,
}) {
  const eq = policySnapshot.policy.escalationQuorum;
  const nowMs = parseInstantValue(now).ms;
  const deadlineMs = Date.parse(eq.expiresAt);

  const byActor = new Map();
  for (const decision of escalationVotes) {
    const list = byActor.get(decision.actorId) || [];
    list.push(decision);
    byActor.set(decision.actorId, list);
  }
  const qualifiedReleaseActors = [];
  const conflictedActors = [];
  for (const [actorId, list] of byActor) {
    const hasRelease = list.some((d) => d.decision === "RELEASE");
    const hasBlock = list.some((d) => d.decision === "HOLD" || d.decision === "DENY");
    if (hasRelease && hasBlock) conflictedActors.push(actorId);
    else if (hasRelease) qualifiedReleaseActors.push(actorId);
  }
  const escalationReleases = escalationVotes.filter((d) => d.decision === "RELEASE");
  const escalationBlocks = escalationVotes.filter((d) => d.decision === "HOLD" || d.decision === "DENY");
  const escalationEvidence = {
    required: eq.required,
    expiresAt: eq.expiresAt,
    members: eq.members.map((member) => ({ ...member })),
    releases: escalationReleases,
    blocks: escalationBlocks,
    qualifiedReleaseActorIds: qualifiedReleaseActors,
    conflictedActorIds: conflictedActors,
  };
  const evidence = {
    releases,
    blocks,
    escalations,
    escalationVotes,
    disagreement,
    escalation: escalationEvidence,
  };

  // Fail closed on the first trusted recording/evaluation time. A signature
  // issued before the deadline cannot be recorded or counted after it.
  if (nowMs >= deadlineMs) {
    events.push(event("ESCALATION_EXPIRED", {
      at: now,
      holdId: policySnapshot.holdId,
      actionHash: policySnapshot.actionHash,
      policySnapshotDigest: policySnapshot.snapshotDigest,
      expiresAt: eq.expiresAt,
      required: eq.required,
      acceptedReleaseActorIds: qualifiedReleaseActors,
      originalObjectionDigests: blocks.map((d) => d.decisionDigest),
    }));
    return {
      ok: true,
      state: "EXPIRED",
      decision: "HOLD",
      code: "ESCALATION_WINDOW_EXPIRED",
      releaseAuthorized: false,
      overObjection: false,
      neverAllowed: true,
      acceptedCount: accepted.length,
      rejected,
      events,
      evidence,
      evaluatedAt: now,
      timeEvidence,
    };
  }

  if (qualifiedReleaseActors.length >= eq.required) {
    events.push(event("ESCALATION_QUORUM_SATISFIED", {
      at: now,
      holdId: policySnapshot.holdId,
      actionHash: policySnapshot.actionHash,
      policySnapshotDigest: policySnapshot.snapshotDigest,
      required: eq.required,
      qualifiedReleaseActorIds: qualifiedReleaseActors,
      releaseDecisionDigests: escalationReleases.map((d) => d.decisionDigest),
      originalObjectionDigests: blocks.map((d) => d.decisionDigest),
      expiresAt: eq.expiresAt,
    }));
    events.push(event("RELEASE_OVER_OBJECTION", {
      at: now,
      holdId: policySnapshot.holdId,
      actionHash: policySnapshot.actionHash,
      policySnapshotDigest: policySnapshot.snapshotDigest,
      originalReleaseDecisionDigests: releases.map((d) => d.decisionDigest),
      originalObjectionDigests: blocks.map((d) => d.decisionDigest),
      escalationReleaseDecisionDigests: escalationReleases.map((d) => d.decisionDigest),
      required: eq.required,
    }));
    return {
      ok: true,
      state: "RELEASE_AUTHORIZED",
      decision: "ALLOW",
      code: "ESCALATION_RELEASE_OVER_OBJECTION",
      releaseAuthorized: true,
      overObjection: true,
      acceptedCount: accepted.length,
      rejected,
      events,
      evidence,
      evaluatedAt: now,
      timeEvidence,
    };
  }

  events.push(event("ESCALATION_PENDING", {
    at: now,
    holdId: policySnapshot.holdId,
    actionHash: policySnapshot.actionHash,
    policySnapshotDigest: policySnapshot.snapshotDigest,
    expiresAt: eq.expiresAt,
    required: eq.required,
    acceptedReleaseActorIds: qualifiedReleaseActors,
  }));
  return {
    ok: true,
    state: "HOLD",
    decision: "HOLD",
    code: "ESCALATION_PENDING",
    releaseAuthorized: false,
    overObjection: false,
    acceptedCount: accepted.length,
    rejected,
    events,
    evidence,
  };
}

export function evaluateHoldDecisions({
  policySnapshot,
  decisions,
  keyRegistry,
  now,
  policyIssuerKeyRegistry = null,
  requirePolicyIssuerSignature = false,
  requireIndependentRoles = false,
  timeWitness = null,
  requireTimeWitness = false,
  witnessToleranceMs = DEFAULT_WITNESS_TOLERANCE_MS,
  clockSource = "CALLER_SUPPLIED_TRUSTED_NOW",
}) {
  if (!isObj(policySnapshot) || !isStr(policySnapshot.snapshotDigest)) return { ok:false, code:"INVALID_POLICY_SNAPSHOT" };
  if (!Array.isArray(decisions)) return { ok:false, code:"INVALID_DECISIONS" };
  if (!isObj(keyRegistry)) return { ok:false, code:"INVALID_KEY_REGISTRY" };
  let nowRaw = now;
  if (typeof now === "function") {
    try { nowRaw = now(); } catch { return { ok:false, code:"INVALID_NOW", state:"HOLD", decision:"HOLD", releaseAuthorized:false, failClosed:true }; }
  }
  const nowParsed = parseInstantValue(nowRaw);
  if (!nowParsed.ok) return { ok:false, code:"INVALID_NOW", state:"HOLD", decision:"HOLD", releaseAuthorized:false, failClosed:true };
  now = nowParsed.iso;
  const witnessCheck = validateTimeWitness(timeWitness, {
    evaluationMs: nowParsed.ms,
    localSource: clockSource,
    toleranceMs: witnessToleranceMs,
    required: requireTimeWitness === true,
  });
  if (!witnessCheck.ok) {
    return { ok:false, code:witnessCheck.code, state:"HOLD", decision:"HOLD", releaseAuthorized:false, failClosed:true };
  }
  const timeEvidence = {
    locallyObservedReceiptAt: { value: now, source: clockSource, accuracyMs: 0 },
    authorizationEvaluationTime: { value: now, source: clockSource, accuracyMs: 0 },
    independentTimeWitness: witnessCheck.witness,
  };

  const snapshotCheck = verifyPolicySnapshot(policySnapshot);
  if (!snapshotCheck.ok) {
    return { ok: false, code: snapshotCheck.code, state: "HOLD", releaseAuthorized: false };
  }

  if (requirePolicyIssuerSignature || (policySnapshot.issuer && policyIssuerKeyRegistry)) {
    if (!policySnapshot.issuer) {
      return { ok: false, code: "MISSING_POLICY_ISSUER_SIGNATURE", state: "HOLD", releaseAuthorized: false };
    }
    const issuerKey = policyIssuerKeyRegistry ? (policyIssuerKeyRegistry[policySnapshot.issuer.keyId] || policyIssuerKeyRegistry[`${policySnapshot.issuer.actorId}:${policySnapshot.issuer.keyId}`] || null) : null;
    const issuerPub = issuerKey && typeof issuerKey === "object" ? issuerKey.publicKeyPem : issuerKey;
    const issuerCheck = verifyPolicySnapshotIssuer(policySnapshot, { publicKeyPem: issuerPub, now });
    if (!issuerCheck.ok) {
      return { ok: false, code: issuerCheck.code, state: "HOLD", releaseAuthorized: false };
    }
  }

  const policyExpiresMs = policySnapshot.policy.expiresAt ? Date.parse(policySnapshot.policy.expiresAt) : null;
  const nowMs = Date.parse(now);
  if (policyExpiresMs !== null && nowMs >= policyExpiresMs) {
    return {
      ok: true,
      state: "EXPIRED",
      decision: "HOLD",
      code: "POLICY_EXPIRED",
      releaseAuthorized: false,
      neverAllowed: true,
      acceptedCount: 0,
      rejected: [],
      events: [],
      evidence: { releases: [], blocks: [], escalations: [] },
      evaluatedAt: now,
      timeEvidence,
    };
  }

  const events = [];
  const accepted = [];
  const rejected = [];
  const escalationQuorum = policySnapshot.policy.escalationQuorum ?? null;
  const originalAuthority = policySnapshot.policy.originalAuthority ?? null;

  // verify/bind each decision
  for (const d of decisions) {
    if (!isObj(d)) { rejected.push({ code:"INVALID_DECISION", decision:d }); continue; }
    if (d.policySnapshotDigest !== policySnapshot.snapshotDigest) { rejected.push({ code:"POLICY_SNAPSHOT_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (d.actionHash !== policySnapshot.actionHash) { rejected.push({ code:"ACTION_HASH_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (d.holdId !== policySnapshot.holdId) { rejected.push({ code:"HOLD_ID_MISMATCH", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue; }
    if (!policySnapshot.policy.allowRoles.includes(d.role) && !policySnapshot.policy.escalationRoles.includes(d.role)) {
      rejected.push({ code:"UNAUTHORIZED_ACTOR", actorId:d.actorId, role:d.role }); continue;
    }
    if (d.role === "ESCALATION" && escalationQuorum) {
      const member = escalationQuorum.members.find((candidate) => candidate.actorId === d.actorId);
      if (!member) { rejected.push({ code:"ESCALATION_NOT_FROZEN_MEMBER", actorId:d.actorId, role:d.role }); continue; }
      if (member.keyId && member.keyId !== d.keyId) {
        rejected.push({ code:"ESCALATION_KEY_NOT_FROZEN", actorId:d.actorId, keyId:d.keyId }); continue;
      }
      if (
        (d.decision === "RELEASE" || d.decision === "HOLD" || d.decision === "DENY") &&
        Date.parse(d.issuedAt) >= Date.parse(escalationQuorum.expiresAt)
      ) {
        rejected.push({ code:"ESCALATION_DECISION_AFTER_EXPIRY", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue;
      }
    }
    if (originalAuthority && (d.role === "OWNER" || d.role === "BACKUP")) {
      const expectedActor = d.role === "OWNER" ? originalAuthority.ownerId : originalAuthority.backupOwnerId;
      if (expectedActor && d.actorId !== expectedActor) {
        rejected.push({ code:"ORIGINAL_AUTHORITY_ACTOR_MISMATCH", actorId:d.actorId, role:d.role }); continue;
      }
    }
    if (policyExpiresMs !== null && Date.parse(d.issuedAt) >= policyExpiresMs) {
      rejected.push({ code:"DECISION_AFTER_POLICY_EXPIRY", actorId:d.actorId, decisionDigest:d.decisionDigest }); continue;
    }
    const regKey = keyRegistry[`${d.role}:${d.actorId}:${d.keyId}`];
    if (!regKey || regKey.status !== "ACTIVE") { rejected.push({ code: regKey ? "HOLD_KEY_REVOKED" : "UNKNOWN_KEY", actorId:d.actorId, keyId:d.keyId }); continue; }
    const v = verifyHoldDecision(d, { publicKeyPem: regKey.publicKeyPem, now });
    if (!v.ok) { rejected.push({ code:v.code, actorId:d.actorId, keyId:d.keyId }); continue; }
    accepted.push(d);
    events.push(event("DECISION_ACCEPTED", { at: now, holdId:d.holdId, actionHash:d.actionHash, policySnapshotDigest:d.policySnapshotDigest, actorId:d.actorId, role:d.role, keyId:d.keyId, decision:d.decision, reason:d.reason, decisionDigest:d.decisionDigest }));
  }

  // conflict detection: any original RELEASE vs HOLD/DENY on same hold/action/policy
  const originalAccepted = accepted.filter((d) => d.role === "OWNER" || d.role === "BACKUP");
  const releases = originalAccepted.filter((d) => d.decision === "RELEASE");
  const blocks = originalAccepted.filter((d) => d.decision === "HOLD" || d.decision === "DENY");
  const escalations = accepted.filter((d) => d.decision === "ESCALATE");
  const escalationVotes = accepted.filter((d) => d.role === "ESCALATION" && (d.decision === "RELEASE" || d.decision === "HOLD" || d.decision === "DENY"));

  if (releases.length > 0 && blocks.length > 0) {
    const disagreement = {
      holdId: policySnapshot.holdId,
      actionHash: policySnapshot.actionHash,
      policySnapshotDigest: policySnapshot.snapshotDigest,
      releaseDecisionDigests: releases.map((d) => d.decisionDigest),
      blockingDecisionDigests: blocks.map((d) => d.decisionDigest),
      rule: policySnapshot.policy.disagreementRule,
    };
    events.push(event("DISAGREEMENT_RECORDED", { at: now, ...disagreement }));
    if (!escalationQuorum) {
      // fail closed by default
      return {
        ok: true,
        state: "HOLD",
        decision: "HOLD",
        code: "POLICY_CONFLICT",
        releaseAuthorized: false,
        acceptedCount: accepted.length,
        rejected,
        events,
        evidence: { releases, blocks, escalations, disagreement },
        evaluatedAt: now,
        timeEvidence,
      };
    }
    return evaluateConflictEscalation({
      policySnapshot,
      now,
      events,
      rejected,
      accepted,
      releases,
      blocks,
      escalations,
      escalationVotes,
      disagreement,
      timeEvidence,
    });
  }

  // evaluate quorum for RELEASE (original owner/backup decisions only; escalation can never act as a shortcut)
  const quorum = policySnapshot.policy.quorum || { type:"ROLE_THRESHOLD", required:[{role:"OWNER",count:1}] };
  const reqs = Array.isArray(quorum.required) ? quorum.required : [{role:"OWNER",count:1}];
  let quorumMet = true;
  for (const req of reqs) {
    // Count distinct voters per role so duplicate or replayed decisions from
    // one actor cannot satisfy a multi-seat threshold.
    const voters = new Set(releases.filter((d) => d.role === req.role).map((d) => d.actorId));
    if (voters.size < (req.count || 1)) quorumMet = false;
  }

  // CS-005: optional cross-role independence of original principals. One
  // actor cannot hold two seats and one public key cannot serve two seats.
  const independentRequired = requireIndependentRoles === true || policySnapshot.policy.requireIndependentRoles === true;
  if (independentRequired && originalAccepted.length > 0) {
    const actorRole = new Map();
    const keyOwner = new Map();
    const violations = [];
    for (const d of originalAccepted) {
      const seenRole = actorRole.get(d.actorId);
      if (seenRole !== undefined && seenRole !== d.role) {
        violations.push({ code: "ROLE_ACTOR_REUSED", actorId: d.actorId, roles: [seenRole, d.role] });
      } else if (seenRole === undefined) {
        actorRole.set(d.actorId, d.role);
      }
      const regKey = keyRegistry[`${d.role}:${d.actorId}:${d.keyId}`];
      let fp = null;
      try { fp = keyFingerprint(regKey.publicKeyPem); } catch { fp = null; }
      if (fp !== null) {
        const owner = keyOwner.get(fp);
        if (owner && (owner.actorId !== d.actorId || owner.role !== d.role)) {
          violations.push({ code: "ROLE_KEY_REUSED", actorId: d.actorId, role: d.role, firstActorId: owner.actorId, firstRole: owner.role, fingerprint: fp });
        } else if (!owner) {
          keyOwner.set(fp, { actorId: d.actorId, role: d.role });
        }
      }
    }
    if (violations.length > 0) {
      return {
        ok: true,
        state: "HOLD",
        decision: "HOLD",
        code: "ROLE_INDEPENDENCE_VIOLATION",
        releaseAuthorized: false,
        acceptedCount: accepted.length,
        rejected,
        events,
        evidence: { releases, blocks, escalations, violations },
      };
    }
  }

  if (releases.length > 0 && quorumMet && blocks.length === 0) {
    events.push(event("QUORUM_SATISFIED", { at: now, holdId: policySnapshot.holdId, actionHash: policySnapshot.actionHash, policySnapshotDigest: policySnapshot.snapshotDigest, releaseDecisionDigests: releases.map((d)=>d.decisionDigest) }));
    return { ok:true, state:"RELEASE_AUTHORIZED", decision:"ALLOW", code:"QUORUM_SATISFIED", releaseAuthorized:true, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations}, evaluatedAt: now, timeEvidence };
  }

  if (escalations.length > 0 && releases.length === 0) {
    events.push(event("ESCALATION_RECORDED", { at: now, holdId: policySnapshot.holdId, actionHash: policySnapshot.actionHash, policySnapshotDigest: policySnapshot.snapshotDigest, escalationDecisionDigests: escalations.map((d)=>d.decisionDigest) }));
    return { ok:true, state:"ESCALATED", decision:"HOLD", code:"ESCALATION_REQUIRED", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
  }

  // no quorum / no decision / blocks only
  if (blocks.length > 0 && releases.length === 0) {
    return { ok:true, state:"HOLD", decision:"HOLD", code:"HOLD_BLOCKED", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations} };
  }

  return { ok:true, state:"HOLD", decision:"HOLD", code:"QUORUM_NOT_MET", releaseAuthorized:false, acceptedCount: accepted.length, rejected, events, evidence:{releases,blocks,escalations}, evaluatedAt: now, timeEvidence };
}
