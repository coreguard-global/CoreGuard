/**
 * Distributed replay fence across independent shard files.
 *
 * A claim must be written consistently to every shard before execution is
 * allowed. Missing, conflicting or partially written shards fail closed:
 *   ACCEPTED            -> first claim, consistent on all shards
 *   REPLAY_DUPLICATE    -> identical claim already on all shards
 *   CONFLICT            -> same intentId with another digest
 *   INCONSISTENT        -> one or more shards missing/diverged (fail closed)
 *   PARTIAL_FAILURE     -> write failed midway (fail closed; recover/retry)
 *
 * The shard files are independent; this is a local reference implementation
 * of the consistency boundary, not a deployed consensus network.
 */

import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ExecutionTrustError } from "./crypto.mjs";
import { acquireFileLock } from "./lock.mjs";

export const REPLAY_SHARD_PROTOCOL = "CG-ET/1:REPLAY-SHARD";

function readShard(filePath) {
  if (!existsSync(filePath)) return { protocol: REPLAY_SHARD_PROTOCOL, version: 1, claims: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new ExecutionTrustError("SHARD_CORRUPT", `cannot parse replay shard ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || parsed.protocol !== REPLAY_SHARD_PROTOCOL || !Array.isArray(parsed.claims)) {
    throw new ExecutionTrustError("SHARD_CORRUPT", `invalid replay shard: ${filePath}`);
  }
  return parsed;
}

function writeShardAtomic(filePath, state) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(filePath)}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(state)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, filePath);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

export class DistributedReplayFence {
  constructor(shardPaths) {
    if (!Array.isArray(shardPaths) || shardPaths.length === 0) {
      throw new ExecutionTrustError("SHARDS_REQUIRED", "at least one shard path is required");
    }
    if (shardPaths.some((path) => typeof path !== "string" || path.length === 0)) {
      throw new ExecutionTrustError("SHARD_PATH_INVALID", "shard paths must be non-empty strings");
    }
    const normalized = shardPaths.map((path) => resolve(path));
    if (new Set(normalized).size !== normalized.length) {
      throw new ExecutionTrustError("SHARDS_DUPLICATE", "shard paths must be distinct after normalization");
    }
    this.shardPaths = [...normalized].sort();
  }

  _lockPaths() {
    return this.shardPaths.map((shard) => `${shard}.lock`);
  }

  async _withAllShardLocks(fn) {
    const locks = [];
    try {
      for (const lockPath of this._lockPaths()) {
        locks.push(await acquireFileLock(lockPath));
      }
      return await fn();
    } finally {
      for (const lock of locks.reverse()) {
        try { await lock.release(); } catch {}
      }
    }
  }

  async claim({ intentId, digest, now = 0 } = {}) {
    if (typeof intentId !== "string" || intentId.length === 0) {
      throw new ExecutionTrustError("INTENT_ID_REQUIRED", "intentId required");
    }
    if (typeof digest !== "string" || digest.length === 0) {
      throw new ExecutionTrustError("CLAIM_DIGEST_REQUIRED", "digest required");
    }
    return this._withAllShardLocks(async () => {
      const states = this.shardPaths.map((shard) => ({ shard, state: readShard(shard) }));
      const existing = states.map(({ state }) => state.claims.filter((claim) => claim.intentId === intentId));
      const foundOn = existing.filter((claims) => claims.length > 0).length;
      if (foundOn > 0) {
        const digests = new Set();
        for (const claims of existing) {
          for (const claim of claims) digests.add(claim.digest);
        }
        if (digests.size > 1 || [...digests].some((value) => value !== digest)) {
          return { status: "CONFLICT", code: "REPLAY_CONFLICT", executionAllowed: false, foundOn, shardCount: states.length };
        }
        if (foundOn !== states.length || existing.some((claims) => claims.length > 1)) {
          return { status: "INCONSISTENT", code: "SHARD_DIVERGENCE", executionAllowed: false, foundOn, shardCount: states.length };
        }
        return { status: "REPLAY_DUPLICATE", code: "DUPLICATE_CLAIM", executionAllowed: false, foundOn, shardCount: states.length };
      }

      const claim = { intentId, digest, claimedAt: now };
      let written = 0;
      try {
        for (const { shard, state } of states) {
          state.claims.push(claim);
          writeShardAtomic(shard, state);
          written += 1;
        }
      } catch (error) {
        return {
          status: "PARTIAL_FAILURE",
          code: "SHARD_WRITE_FAILED",
          executionAllowed: false,
          written,
          shardCount: states.length,
          message: error instanceof Error ? error.message : String(error),
        };
      }
      return { status: "ACCEPTED", executionAllowed: true, written, shardCount: states.length, claim };
    });
  }

  /**
   * Repair a divergence only when every existing shard agrees on one digest;
   * otherwise stay INCONSISTENT. Never changes an accepted digest.
   */
  async repair({ intentId } = {}) {
    if (typeof intentId !== "string" || intentId.length === 0) {
      throw new ExecutionTrustError("INTENT_ID_REQUIRED", "intentId required");
    }
    return this._withAllShardLocks(async () => {
      const states = this.shardPaths.map((shard) => ({ shard, state: readShard(shard) }));
      const claimsPerShard = states.map(({ state }) => state.claims.filter((claim) => claim.intentId === intentId));
      const allClaims = claimsPerShard.flat();
      if (allClaims.length === 0) {
        return { status: "NOT_FOUND", executionAllowed: false };
      }
      const digests = new Set(allClaims.map((claim) => claim.digest));
      if (digests.size !== 1) {
        return { status: "INCONSISTENT", code: "REPLAY_CONFLICT", executionAllowed: false };
      }
      const digest = [...digests][0];
      const claim = { intentId, digest, claimedAt: 0 };
      for (let i = 0; i < states.length; i++) {
        if (claimsPerShard[i].length === 0) {
          states[i].state.claims.push({ ...claim, claimedAt: allClaims[0].claimedAt ?? 0 });
          writeShardAtomic(states[i].shard, states[i].state);
        }
      }
      return { status: "REPAIRED", digest, executionAllowed: false };
    });
  }
}
