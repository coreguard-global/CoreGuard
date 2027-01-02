// Multi-region resilience simulation reference (CG-MR/1).
//
// Local, synthetic simulation of three regions on one host. Region state is
// kept in memory and optionally persisted to local JSON files. Network
// partitions and region failures are simulated in-process.
//
// Boundaries: this is NOT a consensus protocol, NOT a real multi-region
// deployment, NOT production high availability and NOT a disaster-recovery
// guarantee. Production status remains HOLD.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const MR_SCHEMA = "coreguard.multi-region-resilience/1";
export const MR_BACKUP_SCHEMA = "coreguard.multi-region-resilience.backup/1";
export const QUORUM = 2;

export const code = Object.freeze({
  LEADER_ELECTED: "LEADER_ELECTED",
  NO_QUORUM: "NO_QUORUM",
  REGION_UNAVAILABLE: "REGION_UNAVAILABLE",
  REGION_CORRUPT: "REGION_CORRUPT",
  REGION_NOT_FOUND: "REGION_NOT_FOUND",
  NOT_LEADER: "NOT_LEADER",
  REQUEST_INVALID: "REQUEST_INVALID",
  COMMITTED_QUORUM: "COMMITTED_QUORUM",
  DUPLICATE_REQUEST: "DUPLICATE_REQUEST",
  STALE_EPOCH: "STALE_EPOCH",
  LEADER_FENCED: "LEADER_FENCED",
  SPLIT_BRAIN_CONFLICT: "SPLIT_BRAIN_CONFLICT",
  LOG_DIVERGENCE: "LOG_DIVERGENCE",
  REGION_CAUGHT_UP: "REGION_CAUGHT_UP",
  CAUGHT_UP: "CAUGHT_UP",
  BACKUP_CREATED: "BACKUP_CREATED",
  BACKUP_INVALID: "BACKUP_INVALID",
  BACKUP_DIGEST_MISMATCH: "BACKUP_DIGEST_MISMATCH",
  BACKUP_INCONSISTENT: "BACKUP_INCONSISTENT",
  RESTORED_FROM_BACKUP: "RESTORED_FROM_BACKUP",
  RESTORE_WOULD_ROLLBACK: "RESTORE_WOULD_ROLLBACK",
  RESTORE_CONFLICT: "RESTORE_CONFLICT",
});

export class SimError extends Error {
  constructor(errorCode, message) {
    super(message ?? errorCode);
    this.code = errorCode;
  }
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const deepCopy = (v) => JSON.parse(JSON.stringify(v));

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function digestObject(value) {
  return "sha256:" + createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function freshState(regionId) {
  return { schema: MR_SCHEMA, region: regionId, epoch: 0, votedEpoch: 0, role: "FOLLOWER", committed: [] };
}

function validEntry(entry, index) {
  return isPlainObject(entry)
    && entry.seq === index + 1
    && typeof entry.requestId === "string"
    && entry.requestId.length > 0
    && typeof entry.payloadDigest === "string"
    && entry.payloadDigest.length > 0
    && Number.isInteger(entry.epoch);
}

function validState(state, regionId) {
  if (!isPlainObject(state) || state.schema !== MR_SCHEMA || state.region !== regionId) return false;
  if (!Number.isInteger(state.epoch) || state.epoch < 0) return false;
  if (!Number.isInteger(state.votedEpoch) || state.votedEpoch < 0) return false;
  if (state.role !== "LEADER" && state.role !== "FOLLOWER") return false;
  if (!Array.isArray(state.committed)) return false;
  return state.committed.every((entry, index) => validEntry(entry, index));
}

export function verifyBackup(backup) {
  if (!isPlainObject(backup)) return { ok: false, code: code.BACKUP_INVALID };
  if (backup.schema !== MR_BACKUP_SCHEMA) return { ok: false, code: code.BACKUP_INVALID };
  if (!Number.isInteger(backup.epoch) || backup.epoch < 0) return { ok: false, code: code.BACKUP_INVALID };
  if (!Array.isArray(backup.entries)) return { ok: false, code: code.BACKUP_INVALID };
  if (!backup.entries.every((entry, index) => validEntry(entry, index))) {
    return { ok: false, code: code.BACKUP_INVALID };
  }
  if (typeof backup.digest !== "string" || digestObject(backup.entries) !== backup.digest) {
    return { ok: false, code: code.BACKUP_DIGEST_MISMATCH };
  }
  return { ok: true };
}

export class RegionCluster {
  constructor({ regions = ["region-a", "region-b", "region-c"], dir = null } = {}) {
    if (!Array.isArray(regions) || regions.length < 3 || new Set(regions).size !== regions.length) {
      throw new SimError(code.REGION_NOT_FOUND, "at least three distinct regions are required");
    }
    if (dir !== null && (typeof dir !== "string" || dir.length === 0)) {
      throw new SimError(code.REGION_NOT_FOUND, "dir must be a path or null");
    }
    this.ids = [...regions];
    this.dir = dir;
    this.down = new Set();
    this.partitions = null;
    this.corrupt = new Set();
    this.regions = new Map();
    if (this.dir) fs.mkdirSync(this.dir, { recursive: true });
    for (const id of this.ids) this.regions.set(id, this.#load(id));
  }

  #path(id) {
    return path.join(this.dir, `${id}.json`);
  }

  #load(id) {
    if (!this.dir) return freshState(id);
    const file = this.#path(id);
    if (!fs.existsSync(file)) return freshState(id);
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!validState(parsed, id)) {
        this.corrupt.add(id);
        return null;
      }
      return parsed;
    } catch {
      this.corrupt.add(id);
      return null;
    }
  }

  persist(id) {
    if (!this.dir) return;
    const state = this.regions.get(id);
    if (!state) return;
    const file = this.#path(id);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  }

  get(id) {
    if (!this.ids.includes(id)) return null;
    if (this.corrupt.has(id)) return null;
    return this.regions.get(id) ?? null;
  }

  setDown(id, down = true) {
    if (!this.ids.includes(id)) throw new SimError(code.REGION_NOT_FOUND, `unknown region: ${id}`);
    if (down) this.down.add(id);
    else this.down.delete(id);
  }

  // groups is an array of region arrays. null heals every partition.
  setPartition(groups) {
    if (groups === null) {
      this.partitions = null;
      return;
    }
    if (!Array.isArray(groups) || groups.flat().some((id) => !this.ids.includes(id)) || new Set(groups.flat()).size !== this.ids.length) {
      throw new SimError(code.REGION_NOT_FOUND, "partition must cover every region exactly once");
    }
    this.partitions = groups.map((g) => [...g]);
  }

  reachable(from, to) {
    if (!this.ids.includes(from) || !this.ids.includes(to)) return false;
    if (this.down.has(from) || this.down.has(to)) return false;
    if (!this.partitions) return true;
    return this.partitions.some((group) => group.includes(from) && group.includes(to));
  }

  peersReachable(from) {
    return this.ids.filter((id) => this.reachable(from, id));
  }

  electLeader(candidateId) {
    if (!this.ids.includes(candidateId)) return { decision: "HOLD", code: code.REGION_NOT_FOUND };
    const candidate = this.get(candidateId);
    if (this.down.has(candidateId) || !candidate) {
      return { decision: "HOLD", code: !candidate ? code.REGION_CORRUPT : code.REGION_UNAVAILABLE };
    }
    const voters = this.peersReachable(candidateId).filter((id) => this.get(id) !== null);
    if (voters.length < QUORUM) {
      return { decision: "HOLD", code: code.NO_QUORUM, acks: voters.length };
    }
    let maxEpoch = 0;
    for (const id of voters) {
      const state = this.regions.get(id);
      maxEpoch = Math.max(maxEpoch, state.epoch, state.votedEpoch);
    }
    const epoch = maxEpoch + 1;
    for (const id of voters) {
      const state = this.regions.get(id);
      state.votedEpoch = epoch;
      state.epoch = Math.max(state.epoch, epoch);
      state.role = id === candidateId ? "LEADER" : "FOLLOWER";
      this.persist(id);
    }
    return {
      decision: "COMMITTED",
      code: code.LEADER_ELECTED,
      leader: candidateId,
      epoch,
      acks: voters.length,
      voters: [...voters],
    };
  }

  propose({ via, requestId, payload } = {}) {
    if (typeof requestId !== "string" || requestId.length === 0 || !isPlainObject(payload)) {
      return { decision: "HOLD", code: code.REQUEST_INVALID };
    }
    if (!this.ids.includes(via)) return { decision: "HOLD", code: code.REGION_NOT_FOUND };
    const leader = this.get(via);
    if (this.down.has(via) || !leader) {
      return { decision: "HOLD", code: !leader ? code.REGION_CORRUPT : code.REGION_UNAVAILABLE };
    }
    if (leader.role !== "LEADER") return { decision: "HOLD", code: code.NOT_LEADER };

    const reachable = this.peersReachable(via);
    const entry = {
      seq: leader.committed.length + 1,
      requestId,
      payloadDigest: digestObject(payload),
      epoch: leader.epoch,
    };
    const accepts = [];
    const rejections = [];
    for (const id of reachable) {
      const state = this.get(id);
      if (!state) {
        rejections.push({ region: id, code: code.REGION_CORRUPT });
        continue;
      }
      if (state.committed.some((e) => e.requestId === requestId)) {
        rejections.push({ region: id, code: code.DUPLICATE_REQUEST });
        continue;
      }
      if (state.epoch > leader.epoch) {
        rejections.push({ region: id, code: code.STALE_EPOCH });
        continue;
      }
      if (state.committed.length > leader.committed.length) {
        rejections.push({ region: id, code: code.SPLIT_BRAIN_CONFLICT });
        continue;
      }
      const common = Math.min(state.committed.length, leader.committed.length);
      let conflict = false;
      for (let i = 0; i < common; i++) {
        if (state.committed[i].requestId !== leader.committed[i].requestId
          || state.committed[i].payloadDigest !== leader.committed[i].payloadDigest) {
          conflict = true;
          break;
        }
      }
      if (conflict) {
        rejections.push({ region: id, code: code.SPLIT_BRAIN_CONFLICT });
        continue;
      }
      accepts.push(id);
    }

    if (accepts.length >= QUORUM) {
      // Acceptors receive the leader log prefix plus the new entry (backfill).
      const nextLog = leader.committed.map((e) => ({ ...e }));
      nextLog.push({ ...entry });
      for (const id of accepts) {
        const state = this.regions.get(id);
        state.committed = nextLog.map((e) => ({ ...e }));
        state.epoch = Math.max(state.epoch, entry.epoch);
        this.persist(id);
      }
      return {
        decision: "COMMITTED",
        code: code.COMMITTED_QUORUM,
        entry: { ...entry },
        acks: accepts.length,
        acceptedBy: accepts,
        rejections,
      };
    }

    const stale = rejections.some((r) => r.code === code.STALE_EPOCH);
    if (stale) {
      leader.role = "FOLLOWER";
      leader.epoch = Math.max(leader.epoch, ...reachable.map((id) => this.regions.get(id)?.epoch ?? 0));
      this.persist(via);
      return { decision: "HOLD", code: code.LEADER_FENCED, acks: accepts.length, rejections };
    }
    const conflict = rejections.some((r) => r.code === code.SPLIT_BRAIN_CONFLICT);
    if (conflict) return { decision: "HOLD", code: code.SPLIT_BRAIN_CONFLICT, acks: accepts.length, rejections };
    const duplicate = rejections.some((r) => r.code === code.DUPLICATE_REQUEST);
    if (duplicate) return { decision: "HOLD", code: code.DUPLICATE_REQUEST, acks: accepts.length, rejections };
    if (reachable.length < QUORUM) return { decision: "HOLD", code: code.NO_QUORUM, acks: accepts.length, rejections };
    const fallback = rejections[0]?.code ?? code.NO_QUORUM;
    return { decision: "HOLD", code: fallback, acks: accepts.length, rejections };
  }

  catchUp(regionId) {
    if (!this.ids.includes(regionId)) return { decision: "HOLD", code: code.REGION_NOT_FOUND };
    const self = this.get(regionId);
    if (this.down.has(regionId) || !self) {
      return { decision: "HOLD", code: !self ? code.REGION_CORRUPT : code.REGION_UNAVAILABLE };
    }
    const reachable = this.peersReachable(regionId)
      .map((id) => ({ id, state: this.get(id) }))
      .filter((x) => x.state !== null);

    for (const { id, state } of reachable) {
      const common = Math.min(self.committed.length, state.committed.length);
      for (let i = 0; i < common; i++) {
        if (self.committed[i].requestId !== state.committed[i].requestId
          || self.committed[i].payloadDigest !== state.committed[i].payloadDigest) {
          return { decision: "HOLD", code: code.LOG_DIVERGENCE, peer: id, atSeq: i + 1 };
        }
      }
    }

    const source = reachable.reduce((best, current) => (
      current.state.committed.length > (best?.state.committed.length ?? -1) ? current : best
    ), null);
    if (!source || source.state.committed.length <= self.committed.length) {
      return { decision: "COMMITTED", code: code.CAUGHT_UP, applied: 0, entries: self.committed.length };
    }

    const missing = source.state.committed.slice(self.committed.length).map((entry) => ({ ...entry }));
    self.committed.push(...missing);
    self.epoch = Math.max(self.epoch, source.state.epoch, ...missing.map((entry) => entry.epoch));
    self.votedEpoch = Math.max(self.votedEpoch, source.state.votedEpoch);
    if (self.epoch < source.state.epoch) self.role = "FOLLOWER";
    this.persist(regionId);
    return {
      decision: "COMMITTED",
      code: code.REGION_CAUGHT_UP,
      applied: missing.length,
      entries: self.committed.length,
      digest: digestObject(self.committed),
    };
  }

  backup({ nodes = null } = {}) {
    const ids = (nodes ?? [...this.ids]).filter((id) => !this.down.has(id) && this.get(id) !== null);
    if (ids.length < QUORUM) return { decision: "HOLD", code: code.NO_QUORUM, nodes: ids.length };
    const first = this.regions.get(ids[0]);
    const baseDigest = digestObject(first.committed);
    for (const id of ids.slice(1)) {
      const state = this.regions.get(id);
      if (digestObject(state.committed) !== baseDigest) {
        return { decision: "HOLD", code: code.BACKUP_INCONSISTENT, nodes: ids, digest: baseDigest };
      }
    }
    const entries = deepCopy(first.committed);
    const epoch = Math.max(...ids.map((id) => this.regions.get(id).epoch));
    const backup = {
      schema: MR_BACKUP_SCHEMA,
      epoch,
      entries,
      digest: digestObject(entries),
      nodeCount: ids.length,
    };
    return { decision: "COMMITTED", code: code.BACKUP_CREATED, backup, entries: entries.length, digest: backup.digest };
  }

  restore(regionId, backup, { allowRollback = false } = {}) {
    if (!this.ids.includes(regionId)) return { decision: "HOLD", code: code.REGION_NOT_FOUND };
    if (this.down.has(regionId)) return { decision: "HOLD", code: code.REGION_UNAVAILABLE };
    const check = verifyBackup(backup);
    if (!check.ok) return { decision: "HOLD", code: check.code };

    const existing = this.get(regionId);
    const backupDigest = digestObject(backup.entries);
    if (existing && !allowRollback) {
      const existingDigest = digestObject(existing.committed);
      if (existingDigest !== backupDigest) {
        if (existing.committed.length > backup.entries.length) {
          return { decision: "HOLD", code: code.RESTORE_WOULD_ROLLBACK, existingEntries: existing.committed.length, backupEntries: backup.entries.length };
        }
        if (existing.committed.length === backup.entries.length) {
          return { decision: "HOLD", code: code.RESTORE_CONFLICT, existingEntries: existing.committed.length, backupEntries: backup.entries.length };
        }
      }
    }

    const entries = deepCopy(backup.entries);
    const state = {
      schema: MR_SCHEMA,
      region: regionId,
      epoch: Math.max(existing?.epoch ?? 0, backup.epoch),
      votedEpoch: Math.max(existing?.votedEpoch ?? 0, backup.epoch),
      role: "FOLLOWER",
      committed: entries,
    };
    this.regions.set(regionId, state);
    this.corrupt.delete(regionId);
    this.persist(regionId);
    return {
      decision: "RESTORED",
      code: code.RESTORED_FROM_BACKUP,
      entries: entries.length,
      digest: digestObject(entries),
    };
  }

  wipeRegion(regionId) {
    if (!this.ids.includes(regionId)) throw new SimError(code.REGION_NOT_FOUND, `unknown region: ${regionId}`);
    if (this.dir) {
      fs.rmSync(this.#path(regionId), { force: true });
      fs.rmSync(`${this.#path(regionId)}.tmp`, { force: true });
    }
    this.regions.set(regionId, freshState(regionId));
    this.corrupt.delete(regionId);
    return { region: regionId, wiped: true };
  }

  digests() {
    const out = {};
    for (const id of this.ids) {
      const state = this.get(id);
      out[id] = state ? digestObject(state.committed) : null;
    }
    return out;
  }

  consistent() {
    const states = this.ids.map((id) => this.get(id));
    if (states.some((state) => state === null)) return false;
    return new Set(states.map((state) => digestObject(state.committed))).size === 1;
  }
}

export { freshState };
