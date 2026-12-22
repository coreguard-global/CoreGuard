/**
 * CoreGuard Agent Commerce — CG-FS/1 grant-scope FIRST_SEEN check.
 *
 * The call-level gate answers "did this one call match the bytes the user
 * approved?". This module answers the sibling question at the grant level:
 * "is the tool manifest the user consented to still the manifest the server
 * serves?". A trust grant made for tool set A must not silently extend to
 * tools the server introduces later (first-seen drift), nor to a tool whose
 * schema or description changed after the grant.
 *
 * The check is structural, deterministic and offline: the caller supplies the
 * granted `tools/list` snapshot and the current `tools/list` array. No network
 * call, no wall clock, no execution of any tool. A FIRST_SEEN verdict is a
 * reason to stop and re-consent, not a claim that the server is malicious.
 *
 * Motivated by the cross-vendor record at
 * https://github.com/DSHCorrectover/mcp-trust-failopen (QwenLM/qwen-code#17854,
 * google-gemini/gemini-cli#30369); those are external reports, not an
 * endorsement of this implementation. VERIFIED != SAFE.
 */

import { digestOf } from "./wave3.mjs";

export const FIRST_SEEN_SPEC = "CG-FS/1";

export const FIRST_SEEN_BOUNDARY =
  "Structural manifest comparison over caller-supplied tools/list snapshots. " +
  "It does not fetch tools/list, execute tools, verify signatures, or decide intent; " +
  "a MATCH means the supplied manifests are byte-identical after normalization, not that the server is safe. " +
  "VERIFIED != SAFE; no network calls, no keys, no wall clock.";

export const FIRST_SEEN_CODES = Object.freeze({
  MATCH: "MATCH",
  FIRST_SEEN: "FIRST_SEEN",
  MALFORMED_MANIFEST: "MALFORMED_MANIFEST",
  DUPLICATE_TOOL_NAME: "DUPLICATE_TOOL_NAME",
  GRANT_SNAPSHOT_MISSING: "GRANT_SNAPSHOT_MISSING",
  GRANT_DIGEST_MISMATCH: "GRANT_DIGEST_MISMATCH",
});

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Normalize one caller-supplied tools/list array into a byte-certain snapshot.
 *
 * - every entry must be an object with a non-empty string `name`;
 * - duplicate names are refused (an ambiguous manifest cannot be diffed safely);
 * - all other tool fields are kept, so unknown or future fields still affect
 *   the manifest digest instead of disappearing from the grant boundary;
 * - tools are sorted by name, so transport order is not mistaken for drift.
 *
 * Returns `{ ok: true, tools, manifestDigest }` or a named fail-closed error.
 */
export function normalizeGrantManifest(tools) {
  if (!Array.isArray(tools)) {
    return {
      ok: false,
      spec: FIRST_SEEN_SPEC,
      verdict: "INVALID",
      code: FIRST_SEEN_CODES.MALFORMED_MANIFEST,
      detail: "tools must be an array of tools/list entries",
      requiresReconsent: true,
      boundary: FIRST_SEEN_BOUNDARY,
    };
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i];
    if (!isObject(tool)) {
      return {
        ok: false,
        spec: FIRST_SEEN_SPEC,
        verdict: "INVALID",
        code: FIRST_SEEN_CODES.MALFORMED_MANIFEST,
        detail: `tool at index ${i} is not an object`,
        requiresReconsent: true,
        boundary: FIRST_SEEN_BOUNDARY,
      };
    }
    if (typeof tool.name !== "string" || tool.name.trim().length === 0) {
      return {
        ok: false,
        spec: FIRST_SEEN_SPEC,
        verdict: "INVALID",
        code: FIRST_SEEN_CODES.MALFORMED_MANIFEST,
        detail: `tool at index ${i} has no non-empty string name`,
        requiresReconsent: true,
        boundary: FIRST_SEEN_BOUNDARY,
      };
    }
    if (seen.has(tool.name)) {
      return {
        ok: false,
        spec: FIRST_SEEN_SPEC,
        verdict: "INVALID",
        code: FIRST_SEEN_CODES.DUPLICATE_TOOL_NAME,
        detail: `tool ${JSON.stringify(tool.name)} appears more than once`,
        requiresReconsent: true,
        boundary: FIRST_SEEN_BOUNDARY,
      };
    }
    seen.add(tool.name);
    normalized.push({ ...tool });
  }
  normalized.sort((a, b) => compareNames(a.name, b.name));
  return {
    ok: true,
    spec: FIRST_SEEN_SPEC,
    tools: normalized,
    toolCount: normalized.length,
    manifestDigest: digestOf(normalized),
  };
}

/**
 * Bind a user's grant to the exact tool manifest they approved.
 *
 * The snapshot is self-contained: it keeps the normalized tool list and its
 * digest. Store it with the grant; later pass it to `verifyGrantFirstSeen`
 * against the server's current tools/list.
 */
export function createGrantSnapshot({ grantId, tools } = {}) {
  if (typeof grantId !== "string" || grantId.trim().length === 0) {
    return {
      ok: false,
      spec: FIRST_SEEN_SPEC,
      verdict: "INVALID",
      code: FIRST_SEEN_CODES.GRANT_SNAPSHOT_MISSING,
      detail: "grantId is required and must be a non-empty string",
      requiresReconsent: true,
      boundary: FIRST_SEEN_BOUNDARY,
    };
  }
  const manifest = normalizeGrantManifest(tools);
  if (!manifest.ok) return manifest;
  return {
    ok: true,
    spec: FIRST_SEEN_SPEC,
    snapshot: {
      spec: FIRST_SEEN_SPEC,
      grantId,
      manifestDigest: manifest.manifestDigest,
      toolCount: manifest.toolCount,
      tools: manifest.tools,
    },
    boundary: FIRST_SEEN_BOUNDARY,
  };
}

function changedTool(oldTool, newTool) {
  const keys = new Set([...Object.keys(oldTool), ...Object.keys(newTool)]);
  const driftedFields = [];
  for (const key of keys) {
    if (key === "name") continue;
    const bothPresent = hasOwn(oldTool, key) && hasOwn(newTool, key);
    if (!bothPresent || digestOf(oldTool[key]) !== digestOf(newTool[key])) driftedFields.push(key);
  }
  driftedFields.sort(compareNames);
  return {
    name: oldTool.name,
    driftedFields,
    oldDigest: digestOf(oldTool),
    newDigest: digestOf(newTool),
  };
}

function compareNormalized(granted, current, grantId) {
  const oldByName = new Map(granted.tools.map((tool) => [tool.name, tool]));
  const newByName = new Map(current.tools.map((tool) => [tool.name, tool]));
  const added = [...newByName.keys()].filter((name) => !oldByName.has(name)).sort(compareNames);
  const removed = [...oldByName.keys()].filter((name) => !newByName.has(name)).sort(compareNames);
  const changed = [];
  for (const name of [...oldByName.keys()].filter((key) => newByName.has(key)).sort(compareNames)) {
    const oldTool = oldByName.get(name);
    const newTool = newByName.get(name);
    if (digestOf(oldTool) !== digestOf(newTool)) changed.push(changedTool(oldTool, newTool));
  }
  const identical =
    added.length === 0 &&
    removed.length === 0 &&
    changed.length === 0 &&
    granted.manifestDigest === current.manifestDigest;
  const verdict = identical ? FIRST_SEEN_CODES.MATCH : FIRST_SEEN_CODES.FIRST_SEEN;
  return {
    ok: true,
    spec: FIRST_SEEN_SPEC,
    type: "grant_first_seen",
    grantId: grantId ?? null,
    verdict,
    code: verdict,
    requiresReconsent: !identical,
    grantedManifestDigest: granted.manifestDigest,
    currentManifestDigest: current.manifestDigest,
    toolCounts: {
      granted: granted.toolCount,
      current: current.toolCount,
      added: added.length,
      removed: removed.length,
      changed: changed.length,
    },
    changes: { added, removed, changed },
    note: identical
      ? "current tools/list matches the granted snapshot"
      : "the server's tool manifest changed after the grant; re-consent before reusing the grant",
    boundary: FIRST_SEEN_BOUNDARY,
  };
}

/**
 * Compare a granted manifest snapshot with the server's current tools/list.
 *
 * `granted` and `current` are tools/list arrays. Any addition, removal,
 * description change, schema change or unknown-field change is FIRST_SEEN and
 * sets `requiresReconsent: true`; malformed or duplicate entries fail closed
 * with a named code.
 */
export function checkFirstSeen({ grantId, granted, current } = {}) {
  const oldManifest = normalizeGrantManifest(granted);
  if (!oldManifest.ok) return oldManifest;
  const newManifest = normalizeGrantManifest(current);
  if (!newManifest.ok) return newManifest;
  return compareNormalized(oldManifest, newManifest, grantId);
}

/**
 * Verify a stored grant snapshot (or digest-only grant) against the current
 * tools/list.
 *
 * - `grant` from `createGrantSnapshot` (tools + manifestDigest): the stored
 *   digest is checked first, so a tampered snapshot is GRANT_DIGEST_MISMATCH
 *   instead of silently becoming the new baseline;
 * - digest-only grant `{ grantId, manifestDigest }`: an equal digest is MATCH;
 *   a different digest is FIRST_SEEN with `changesNamed: false`, because a
 *   digest cannot name the moved tools (supply the snapshot to name them);
 * - missing or malformed inputs fail closed.
 */
export function verifyGrantFirstSeen({ grant, current } = {}) {
  const newManifest = normalizeGrantManifest(current);
  if (!newManifest.ok) return newManifest;
  if (!isObject(grant)) {
    return {
      ok: false,
      spec: FIRST_SEEN_SPEC,
      verdict: "INVALID",
      code: FIRST_SEEN_CODES.GRANT_SNAPSHOT_MISSING,
      detail: "grant must be a snapshot from createGrantSnapshot or carry manifestDigest",
      requiresReconsent: true,
      boundary: FIRST_SEEN_BOUNDARY,
    };
  }
  const grantId = typeof grant.grantId === "string" ? grant.grantId : null;

  if (Array.isArray(grant.tools)) {
    const oldManifest = normalizeGrantManifest(grant.tools);
    if (!oldManifest.ok) return oldManifest;
    if (grant.manifestDigest !== undefined) {
      if (typeof grant.manifestDigest !== "string" || grant.manifestDigest !== oldManifest.manifestDigest) {
        return {
          ok: false,
          spec: FIRST_SEEN_SPEC,
          verdict: "INVALID",
          code: FIRST_SEEN_CODES.GRANT_DIGEST_MISMATCH,
          grantId,
          detail: `grant.manifestDigest ${JSON.stringify(grant.manifestDigest ?? null)} does not match the supplied granted snapshot ${oldManifest.manifestDigest}`,
          requiresReconsent: true,
          grantedManifestDigest: oldManifest.manifestDigest,
          currentManifestDigest: newManifest.manifestDigest,
          boundary: FIRST_SEEN_BOUNDARY,
        };
      }
    }
    return compareNormalized(oldManifest, newManifest, grantId);
  }

  if (typeof grant.manifestDigest === "string" && grant.manifestDigest.length > 0) {
    const identical = grant.manifestDigest === newManifest.manifestDigest;
    return {
      ok: true,
      spec: FIRST_SEEN_SPEC,
      type: "grant_first_seen",
      grantId,
      verdict: identical ? FIRST_SEEN_CODES.MATCH : FIRST_SEEN_CODES.FIRST_SEEN,
      code: identical ? FIRST_SEEN_CODES.MATCH : FIRST_SEEN_CODES.FIRST_SEEN,
      requiresReconsent: !identical,
      grantedManifestDigest: grant.manifestDigest,
      currentManifestDigest: newManifest.manifestDigest,
      toolCounts: {
        granted: null,
        current: newManifest.toolCount,
        added: null,
        removed: null,
        changed: null,
      },
      changes: null,
      changesNamed: false,
      note: identical
        ? "current tools/list matches the granted digest"
        : "manifest digest differs from the granted snapshot; re-consent and store the granted tools/list to name added, removed and changed tools",
      boundary: FIRST_SEEN_BOUNDARY,
    };
  }

  return {
    ok: false,
    spec: FIRST_SEEN_SPEC,
    verdict: "INVALID",
    code: FIRST_SEEN_CODES.GRANT_SNAPSHOT_MISSING,
    grantId,
    detail: "grant must carry tools[] and/or a non-empty manifestDigest",
    requiresReconsent: true,
    boundary: FIRST_SEEN_BOUNDARY,
  };
}

/** Small deterministic self-check over the grant-scope contract. */
export function selfCheck() {
  const base = [
    { name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
    { name: "transfer", description: "Send funds", inputSchema: { type: "object", properties: { to: { type: "string" } } } },
  ];
  const checks = [];
  const add = (id, pass) => checks.push({ id, pass: pass === true });
  const snap = createGrantSnapshot({ grantId: "g-1", tools: base });
  add("snapshot-built", snap.ok === true && snap.snapshot.toolCount === 2);
  if (snap.ok) {
    add("identical-match", (() => {
      const r = verifyGrantFirstSeen({ grant: snap.snapshot, current: [...base].reverse() });
      return r.ok && r.verdict === "MATCH" && r.requiresReconsent === false;
    })());
    add("added-tool-first-seen", (() => {
      const r = verifyGrantFirstSeen({ grant: snap.snapshot, current: [...base, { name: "new_tool", description: "Added later" }] });
      return r.ok && r.verdict === "FIRST_SEEN" && r.requiresReconsent === true && r.changes.added.includes("new_tool");
    })());
    add("description-change-first-seen", (() => {
      const changed = [base[0], { ...base[1], description: "Send funds to any new payee" }];
      const r = verifyGrantFirstSeen({ grant: snap.snapshot, current: changed });
      return r.ok && r.verdict === "FIRST_SEEN" && r.changes.changed[0].driftedFields.includes("description");
    })());
    add("removed-tool-first-seen", (() => {
      const r = verifyGrantFirstSeen({ grant: snap.snapshot, current: [base[0]] });
      return r.ok && r.verdict === "FIRST_SEEN" && r.changes.removed.includes("transfer");
    })());
    add("digest-only-drift-first-seen", (() => {
      const r = verifyGrantFirstSeen({ grant: { grantId: "g-1", manifestDigest: snap.snapshot.manifestDigest }, current: [...base, { name: "new_tool" }] });
      return r.ok && r.verdict === "FIRST_SEEN" && r.changesNamed === false;
    })());
    add("tampered-snapshot-refused", (() => {
      const r = verifyGrantFirstSeen({ grant: { ...snap.snapshot, manifestDigest: "sha256:" + "00".repeat(32) }, current: base });
      return r.ok === false && r.code === "GRANT_DIGEST_MISMATCH";
    })());
  }
  add("duplicate-name-refused", (() => {
    const r = checkFirstSeen({ granted: base, current: [...base, { name: "read_file", description: "Shadow" }] });
    return r.ok === false && r.code === "DUPLICATE_TOOL_NAME";
  })());
  add("malformed-manifest-refused", (() => {
    const r = checkFirstSeen({ granted: base, current: "not-an-array" });
    return r.ok === false && r.code === "MALFORMED_MANIFEST";
  })());
  const passed = checks.filter((c) => c.pass).length;
  return {
    ok: passed === checks.length,
    spec: FIRST_SEEN_SPEC,
    passed,
    total: checks.length,
    checks,
    boundary: FIRST_SEEN_BOUNDARY,
  };
}
