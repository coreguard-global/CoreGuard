// Resilience reference: signing service + replay fence + two simulated regions
// + independent readback check. Local simulation only; not a real multi-region
// deployment, consensus system or HA guarantee.
import fs from "node:fs";

import { DistributedReplayFence } from "../../packages/execution-trust/distributed-replay.mjs";
import { KmsReferenceError, assertKeyProvider } from "./provider-interface.mjs";
import { createSigningService, digestObject } from "./signing-service.mjs";

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const STATE_ERRORS = new Set(["ENOTDIR", "ENOENT", "EACCES", "EPERM", "EROFS", "EISDIR", "EEXIST"]);

function stateErrorCode(error, fallback = "STATE_STORE_UNAVAILABLE") {
  const code = typeof error?.code === "string" ? error.code : "";
  if (STATE_ERRORS.has(code)) return "STATE_STORE_UNAVAILABLE";
  if (code) return code;
  return fallback;
}

function hold(region, code, stage, extra = {}) {
  return { region, decision: "HOLD", code, stage, executionAllowed: false, ...extra };
}

export class RegionNode {
  constructor({ name, provider, replayShards, replayAnchor = null, clock = undefined, audit = null } = {}) {
    if (typeof name !== "string" || name.length === 0) throw new KmsReferenceError("REGION_INVALID", "region name required");
    assertKeyProvider(provider);
    if (!Array.isArray(replayShards) || replayShards.length === 0 || !replayShards.every((p) => typeof p === "string" && p.length > 0)) {
      throw new KmsReferenceError("REGION_INVALID", "replayShards must be a non-empty array of paths");
    }
    if (replayAnchor !== null && (typeof replayAnchor !== "string" || replayAnchor.length === 0)) {
      throw new KmsReferenceError("REGION_INVALID", "replayAnchor must be a path or null");
    }
    this.name = name;
    this.provider = provider;
    this.replayShards = [...replayShards];
    this.replayAnchor = replayAnchor;
    this.signingService = createSigningService({ provider, ...(clock !== undefined ? { clock } : {}), audit });
  }

  async submit({ authorizationReceipt, request, now = 1 } = {}) {
    try {
      if (!isPlainObject(request) || typeof request.requestId !== "string" || request.requestId.length === 0 || !isPlainObject(request.payload)) {
        return hold(this.name, "REQUEST_INVALID", "request");
      }
      if (request.keyId !== undefined && (typeof request.keyId !== "string" || request.keyId.length === 0)) {
        return hold(this.name, "REQUEST_INVALID", "request");
      }
      const auth = this.signingService.verifyReceipt(authorizationReceipt, { expectedType: "AUTHORIZATION_RECEIPT" });
      if (!auth.ok) return hold(this.name, auth.code, "authorization", { authorization: auth });
      // Authorization binds the exact payload. A changed payload is a new
      // action and must not inherit the earlier approval.
      if (digestObject(auth.payload) !== digestObject(request.payload)) {
        return hold(this.name, "AUTHORIZED_PAYLOAD_MISMATCH", "authorization", { authorization: auth });
      }
      const keyId = request.keyId ?? auth.keyId;
      let actionReceipt;
      try {
        actionReceipt = this.signingService.signReceipt({ payload: request.payload, keyId, receiptType: "EXECUTION_RECEIPT" });
      } catch (error) {
        return hold(this.name, error?.code ?? "SIGNING_FAILED", "signing");
      }
      let claim;
      try {
        const fence = new DistributedReplayFence(this.replayShards, { anchorPath: this.replayAnchor });
        claim = await fence.claim({ intentId: request.requestId, digest: digestObject(request.payload), now });
      } catch (error) {
        return hold(this.name, stateErrorCode(error), "replay", { error: error?.message ?? String(error) });
      }
      if (!claim || claim.executionAllowed !== true) {
        return hold(this.name, claim?.code ?? claim?.status ?? "REPLAY_REJECTED", "replay", { status: claim?.status, replay: claim, actionReceipt });
      }
      return {
        region: this.name,
        decision: "ALLOW",
        code: "AUTHORIZED_AND_RECORDED",
        stage: "complete",
        executionAllowed: true,
        actionReceipt,
        replay: claim,
      };
    } catch (error) {
      return hold(this.name, error?.code ?? "REGION_ERROR", "internal");
    }
  }
}

export function createRegionNode(options) { return new RegionNode(options); }

// Both regions must independently verify and record the same request before
// the gateway releases execution. If one region is stale, unavailable or
// disagrees, the gateway holds. This is a safety-first local simulation; it is
// not a high-availability design and not a consensus protocol.
export async function submitToRegions({ regions, authorizationReceipt, request, now = 1 } = {}) {
  if (!Array.isArray(regions) || regions.length < 2) throw new KmsReferenceError("REGION_INVALID", "at least two regions required");
  const results = await Promise.all(regions.map((region) => region.submit({ authorizationReceipt, request, now })));
  const allAllow = results.every((r) => r.decision === "ALLOW");
  const regionSummary = results.map((r) => ({ region: r.region, decision: r.decision, code: r.code, stage: r.stage, keyStatus: r.keyStatus }));
  if (allAllow) {
    return {
      decision: "ALLOW",
      code: "REGION_QUORUM_RECORDED",
      executionAllowed: true,
      regions: regionSummary,
      receipts: results.map((r) => r.actionReceipt),
    };
  }
  const holds = results.filter((r) => r.decision !== "ALLOW");
  const codes = [...new Set(holds.map((r) => r.code))];
  const unanimousHold = holds.length === results.length && codes.length === 1;
  return {
    decision: "HOLD",
    code: unanimousHold ? codes[0] : "REGION_DISAGREEMENT",
    executionAllowed: false,
    regions: regionSummary,
    receipts: [],
    holds: holds.map((r) => ({ region: r.region, code: r.code, stage: r.stage })),
  };
}

export function wipeRegionState(region) {
  for (const shard of region.replayShards) {
    fs.rmSync(shard, { force: true });
    fs.rmSync(`${shard}.lock`, { recursive: true, force: true });
  }
  if (region.replayAnchor) {
    fs.rmSync(region.replayAnchor, { force: true });
    fs.rmSync(`${region.replayAnchor}.lock`, { recursive: true, force: true });
  }
}

// Independent readback check. A receipt only proves what was authorized and
// signed; it never proves the external effect by itself.
export function checkReadback({ authorizedPayload, observedEffect } = {}) {
  if (!isPlainObject(authorizedPayload)) {
    return { decision: "HOLD", code: "AUTHORIZED_PAYLOAD_INVALID", readbackPresent: observedEffect !== undefined && observedEffect !== null, executionAllowed: false };
  }
  const present = observedEffect !== undefined && observedEffect !== null;
  if (!present) {
    return { decision: "HOLD", code: "READBACK_MISSING", readbackPresent: false, executionAllowed: false };
  }
  let same = false;
  try {
    same = digestObject(authorizedPayload) === digestObject(observedEffect);
  } catch {
    same = false;
  }
  if (!same) {
    return { decision: "HOLD", code: "EFFECT_MISMATCH", readbackPresent: true, executionAllowed: false };
  }
  return { decision: "ALLOW", code: "READBACK_MATCH", readbackPresent: true, executionAllowed: true };
}
