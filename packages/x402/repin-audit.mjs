#!/usr/bin/env node
/**
 * repin-audit.mjs — CG-X402-REPIN/1, the re-pin receipt profile for x402
 * issue #4293 (verify402) and its frozen auth-state rows.
 *
 * A pin move before a paid run must not quietly become a terms move. This
 * profile audits caller-supplied upstream evidence (commit range, changed
 * files, protected-surface blob pairs, shared-file patches and a captured
 * read-only example response) and prints, separately:
 *
 *   - production pin: before, after, moved, after == declared head;
 *   - test pin: before, after, stable, named separately;
 *   - changed-file categories under a default-deny allowlist;
 *   - protected rule-surface equality (payment, recovery, price, route,
 *     status and verdict modules);
 *   - shared route files restricted to no-removal, exact free-example
 *     additions only;
 *   - frozen auth-state packet pin (x402-auth-state-v0.2);
 *   - read-only LCX example observation, graded as a quote comparison only,
 *     never a settlement result and never part of the paid run.
 *
 * Offline, deterministic, caller-supplied evidence only. No network, no
 * wallet, no signer, no payment, no settlement, no chain read and no wall
 * clock. VERIFIED != SAFE; PASS != SAFE.
 *
 * Usage:
 *   node packages/x402/repin-audit.mjs --evidence <evidence.json>
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SPEC = "CG-X402-REPIN/1";
export const PROFILE = "x402-repin-audit";
export const AUDIT_SCHEMA = "CG-X402-REPIN-AUDIT/1";
export const BOUNDARY =
  "Offline audit of caller-supplied commit, diff and read-only response evidence only: no network, no wallet, no signer, no payment, no settlement, no chain read and no re-run of the paid service. Pins and rule-surface claims are verified against the supplied hashes and restricted patches; a read-only quote comparison is never a settlement result. VERIFIED != SAFE; PASS != SAFE.";

export const FROZEN_AUTH_STATE = Object.freeze({
  packetId: "x402-auth-state-v0.2",
  packetSha256: "6aac0e01fdfddaeefdb83d5ca233a70d33730f1d68e58beb2bf7a658a8fe6d17",
  packetBytes: 77496,
});

export const PROTECTED_SURFACES = Object.freeze([
  "src/recovery.mjs",
  "src/recovery-store.mjs",
  "src/recovery-persistence.mjs",
  "src/settlement-recovery.mjs",
  "src/payment-mode.mjs",
  "src/payment-status.mjs",
  "src/evm-payment.mjs",
  "src/config.mjs",
  "src/openapi.mjs",
  "src/paid-engine.mjs",
  "src/facilitator-client.mjs",
  "src/preflight.mjs",
  "src/inspect.mjs",
  "mcp-bridge/paid-call.mjs",
  "mcp-bridge/payment-policy.mjs",
  "mcp-bridge/pending-store.mjs",
  "mcp-bridge/x402-client.mjs",
  "mcp-bridge/index.mjs",
]);

export const CATEGORIES = Object.freeze([
  "documentation",
  "website_ui",
  "version_metadata",
  "free_read_only_example",
  "tests",
  "shared_route_file_restricted_additions",
  "terms_surface",
]);

const SHA40_RE = /^[0-9a-f]{40}$/;
const SHA64_RE = /^[0-9a-f]{64}$/;

const DOC_FILES = new Set([
  "README.md",
  "CHANGELOG.md",
  "examples/ONBOARDING.md",
  "mcp-bridge/README.md",
  "mcp-bridge/llms-install.md",
]);
const VERSION_FILES = new Set([
  "package.json",
  "package-lock.json",
  "server.json",
  "mcp-bridge/package.json",
  "mcp-bridge/package-lock.json",
  "src/version.mjs",
]);
const SHARED_FILES = new Set(["src/server.mjs", "src/routers.mjs"]);
const FREE_EXAMPLE_FILES = new Set(["src/swap-example.mjs"]);
const PROTECTED_SET = new Set(PROTECTED_SURFACES);

// Shared route files may add ONLY these exact lines (the audited free LCX
// example wiring). Anything else, including any removed line, fails closed.
const ALLOWED_SHARED_ADDITIONS = Object.freeze({
  "src/server.mjs": [
    /^import \{ createExample \} from "\.\/swap-example\.mjs";$/,
    /<url><loc>https:\/\/vex402\.online\/lcx<\/loc><changefreq>monthly<\/changefreq><priority>0\.8<\/priority><\/url>$/,
    /^const lcxExample = createExample\("lcx"\);$/,
    /^app\.get\("\/lcx\/example", async \(_req, res\) => \{$/,
    /^  res\.set\("Cache-Control", "no-store"\);$/,
    /^  try \{$/,
    /^    res\.json\(await lcxExample\(\)\);$/,
    /^  \} catch \{$/,
    /^    res\.set\("Retry-After", "30"\)\.status\(503\)\.json\(\{ error: "example_unavailable" \}\);$/,
    /^  \}$/,
    /^\}\);$/,
    /^$/,
  ],
  "src/routers.mjs": [
    /^$/,
    /^\/\/ Only server-selected plug-ins can supply a worked example\.$/,
    /^export async function routerExample\(id\) \{$/,
    /^  await loadRouterPlugins\(\);$/,
    /^  const router = registry\.get\(id\);$/,
    /^  if \(!router\?\.example\) throw Error\("Example unavailable"\);$/,
    /^  return router\.example\(\);$/,
    /^\}$/,
  ],
});

function sha256Hex(text) {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === "string" && value.length > 0;
}

function invalid(message) {
  const err = new Error(message);
  err.code = "INVALID_AUDIT_EVIDENCE";
  return err;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (value === undefined) return "null";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function classifyChangedPath(path) {
  if (PROTECTED_SET.has(path)) return "terms_surface";
  if (SHARED_FILES.has(path)) return "shared_route_file_restricted_additions";
  if (FREE_EXAMPLE_FILES.has(path)) return "free_read_only_example";
  if (DOC_FILES.has(path) || (path.startsWith("docs/") && path.endsWith(".md"))) return "documentation";
  if (
    path === "src/landing.html" ||
    path === "src/site-mode.mjs" ||
    path.startsWith("src/site/")
  ) {
    return "website_ui";
  }
  if (VERSION_FILES.has(path)) return "version_metadata";
  if (/^test\/.*\.test\.mjs$/.test(path)) return "tests";
  return "terms_surface";
}

function parseSharedPatch(patch) {
  const lines = patch.split(/\r?\n/);
  const added = [];
  const removed = [];
  let sawHunk = false;
  for (const line of lines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      continue;
    }
    if (line.startsWith("@@")) {
      sawHunk = true;
      continue;
    }
    if (!sawHunk) continue;
    if (line.startsWith("+")) added.push(line.slice(1));
    else if (line.startsWith("-")) removed.push(line.slice(1));
  }
  return { sawHunk, added, removed };
}

function validateSharedPatch(file, patchEntry) {
  if (file.status !== "modified") return { ok: false, reason: "shared_file_not_modified" };
  if (file.deletions !== 0) return { ok: false, reason: "shared_file_has_deletions" };
  if (!patchEntry || !nonEmpty(patchEntry.patch)) return { ok: false, reason: "shared_patch_missing" };
  const parsed = parseSharedPatch(patchEntry.patch);
  if (!parsed.sawHunk) return { ok: false, reason: "shared_patch_has_no_hunk" };
  if (parsed.removed.length > 0) return { ok: false, reason: "shared_patch_removes_lines" };
  if (parsed.added.length === 0) return { ok: false, reason: "shared_patch_adds_no_lines" };
  if (parsed.added.length !== file.additions) {
    return { ok: false, reason: "shared_patch_addition_count_differs" };
  }
  const allowed = ALLOWED_SHARED_ADDITIONS[file.path] || [];
  for (const line of parsed.added) {
    if (!allowed.some((re) => re.test(line))) {
      return { ok: false, reason: `unexpected_added_line:${line.slice(0, 80)}` };
    }
  }
  return { ok: true, addedLines: parsed.added.length, removedLines: 0 };
}

function requireSha40(value, field) {
  if (typeof value !== "string" || !SHA40_RE.test(value)) {
    throw invalid(`${field} must be a 40-character lowercase hex commit/blob SHA`);
  }
}

function requireShape(evidence) {
  if (!isObject(evidence)) throw invalid("evidence must be a JSON object");
  if (evidence.auditSchema !== AUDIT_SCHEMA) throw invalid(`auditSchema must be ${AUDIT_SCHEMA}`);
  if (!nonEmpty(evidence.repository)) throw invalid("repository must be a non-empty string");
  if (!isObject(evidence.notice)) throw invalid("notice must be an object");
  const notice = evidence.notice;
  for (const field of ["declaredBy", "claimedScope"]) {
    if (!nonEmpty(notice[field])) throw invalid(`notice.${field} must be a non-empty string`);
  }
  for (const field of ["productionBefore", "productionAfter", "testBefore", "testAfter"]) {
    requireSha40(notice[field], `notice.${field}`);
  }
  if (typeof notice.testInstanceStays !== "boolean") {
    throw invalid("notice.testInstanceStays must be a boolean");
  }

  if (!isObject(evidence.upstream)) throw invalid("upstream must be an object");
  const upstream = evidence.upstream;
  for (const field of ["baseCommit", "headCommit", "mergeBase"]) {
    requireSha40(upstream[field], `upstream.${field}`);
  }
  if (!nonEmpty(upstream.compareStatus)) throw invalid("upstream.compareStatus must be a non-empty string");
  if (!Number.isInteger(upstream.aheadBy) || upstream.aheadBy < 1) {
    throw invalid("upstream.aheadBy must be a positive integer");
  }
  if (!Number.isInteger(upstream.behindBy) || upstream.behindBy < 0) {
    throw invalid("upstream.behindBy must be a non-negative integer");
  }
  if (!Array.isArray(upstream.commits) || upstream.commits.length === 0) {
    throw invalid("upstream.commits must be a non-empty array");
  }
  for (const [index, commit] of upstream.commits.entries()) {
    if (!isObject(commit)) throw invalid(`upstream.commits[${index}] must be an object`);
    requireSha40(commit.sha, `upstream.commits[${index}].sha`);
    if (!Array.isArray(commit.parents) || !commit.parents.every((p) => typeof p === "string" && SHA40_RE.test(p))) {
      throw invalid(`upstream.commits[${index}].parents must be an array of 40-hex SHAs`);
    }
    if (typeof commit.message !== "string") throw invalid(`upstream.commits[${index}].message must be a string`);
    if (typeof commit.committedAt !== "string") throw invalid(`upstream.commits[${index}].committedAt must be a string`);
  }
  if (!Array.isArray(upstream.changedFiles) || upstream.changedFiles.length === 0) {
    throw invalid("upstream.changedFiles must be a non-empty array");
  }
  for (const [index, file] of upstream.changedFiles.entries()) {
    if (!isObject(file)) throw invalid(`upstream.changedFiles[${index}] must be an object`);
    if (!nonEmpty(file.path)) throw invalid(`upstream.changedFiles[${index}].path must be a non-empty string`);
    if (!["added", "modified", "removed"].includes(file.status)) {
      throw invalid(`upstream.changedFiles[${index}].status must be added, modified or removed`);
    }
    for (const field of ["additions", "deletions"]) {
      if (!Number.isInteger(file[field]) || file[field] < 0) {
        throw invalid(`upstream.changedFiles[${index}].${field} must be a non-negative integer`);
      }
    }
    for (const field of ["blobBefore", "blobAfter"]) {
      if (file[field] !== null && typeof file[field] !== "string") {
        throw invalid(`upstream.changedFiles[${index}].${field} must be a string or null`);
      }
      if (typeof file[field] === "string" && !SHA40_RE.test(file[field])) {
        throw invalid(`upstream.changedFiles[${index}].${field} must be a 40-hex blob SHA or null`);
      }
    }
  }

  if (!isObject(evidence.frozenPacket)) throw invalid("frozenPacket must be an object");
  if (!nonEmpty(evidence.frozenPacket.packetId)) throw invalid("frozenPacket.packetId must be a non-empty string");
  if (typeof evidence.frozenPacket.packetSha256 !== "string" || !SHA64_RE.test(evidence.frozenPacket.packetSha256)) {
    throw invalid("frozenPacket.packetSha256 must be a 64-character lowercase hex digest");
  }
  if (!Number.isInteger(evidence.frozenPacket.packetBytes) || evidence.frozenPacket.packetBytes < 1) {
    throw invalid("frozenPacket.packetBytes must be a positive integer");
  }

  if (!Array.isArray(evidence.protectedSurfaces)) throw invalid("protectedSurfaces must be an array");
  for (const [index, entry] of evidence.protectedSurfaces.entries()) {
    if (!isObject(entry)) throw invalid(`protectedSurfaces[${index}] must be an object`);
    if (!nonEmpty(entry.path)) throw invalid(`protectedSurfaces[${index}].path must be a non-empty string`);
    requireSha40(entry.blobBefore, `protectedSurfaces[${index}].blobBefore`);
    requireSha40(entry.blobAfter, `protectedSurfaces[${index}].blobAfter`);
  }

  if (!Array.isArray(evidence.sharedFilePatches)) throw invalid("sharedFilePatches must be an array");
  for (const [index, entry] of evidence.sharedFilePatches.entries()) {
    if (!isObject(entry)) throw invalid(`sharedFilePatches[${index}] must be an object`);
    if (!nonEmpty(entry.path)) throw invalid(`sharedFilePatches[${index}].path must be a non-empty string`);
    if (typeof entry.patch !== "string") throw invalid(`sharedFilePatches[${index}].patch must be a string`);
  }

  if (evidence.readOnlyExampleObservation !== undefined && !isObject(evidence.readOnlyExampleObservation)) {
    throw invalid("readOnlyExampleObservation must be an object when present");
  }
}

function gradeReadOnlyObservation(obs, fail) {
  if (obs === undefined) {
    return {
      present: false,
      classification: null,
      valid: null,
      httpStatus: null,
      paymentRequiredHeaderPresent: null,
      bodySha256Matched: null,
      settlementResult: false,
      walletUsed: false,
      signingUsed: false,
      paymentMade: false,
      outsidePaidRun: true,
      quote: null,
      boundary: "No read-only example observation supplied.",
    };
  }
  const bodyText = typeof obs.responseBodyText === "string" ? obs.responseBodyText : "";
  const bodySha = typeof obs.responseBodySha256 === "string" ? obs.responseBodySha256 : "";
  const bodyHash = sha256Hex(bodyText);
  const bodySha256Matched = bodySha === bodyHash && SHA64_RE.test(bodySha);
  let body = null;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = null;
  }
  const amountOk = isObject(body) && typeof body.amount === "string" && /^[1-9]\d*$/.test(body.amount);
  const minimumOk = isObject(body) && typeof body.minimum === "string" && /^[1-9]\d*$/.test(body.minimum);
  const minimumNotAboveAmount =
    amountOk && minimumOk && BigInt(body.minimum) <= BigInt(body.amount);
  const routerOk = isObject(body) && typeof body.router === "string" && /^0x[0-9a-fA-F]{40}$/.test(body.router);
  const blockOk = isObject(body) && Number.isSafeInteger(body.blockNumber) && body.blockNumber > 0;
  const original = isObject(body) && isObject(body.original) ? body.original : null;
  const changed = isObject(body) && isObject(body.changed) ? body.changed : null;
  const recipientRe = /^0x[0-9a-fA-F]{40}$/;
  const recipientsOk =
    original !== null &&
    changed !== null &&
    typeof original.recipient === "string" &&
    typeof changed.recipient === "string" &&
    recipientRe.test(original.recipient) &&
    recipientRe.test(changed.recipient) &&
    original.recipient.toLowerCase() !== changed.recipient.toLowerCase();
  const verdictsOk =
    original !== null &&
    changed !== null &&
    original.verdict === "GO" &&
    changed.verdict === "STOP";
  const pathsOk =
    isObject(body) &&
    Array.isArray(body.paths) &&
    body.paths.length > 0 &&
    body.paths.every(
      (route) =>
        Array.isArray(route) &&
        route.length > 0 &&
        route.every((hop) => isObject(hop) && typeof hop.tokenIn === "string" && typeof hop.tokenOut === "string"),
    );
  const valid =
    obs.httpStatus === 200 &&
    obs.paymentRequiredHeaderPresent === false &&
    bodySha256Matched &&
    amountOk &&
    minimumOk &&
    minimumNotAboveAmount &&
    routerOk &&
    blockOk &&
    recipientsOk &&
    verdictsOk &&
    pathsOk;
  if (!valid) fail("read_only_example_observation_invalid");

  const hopsTotal = pathsOk ? body.paths.reduce((sum, route) => sum + route.length, 0) : null;
  return {
    present: true,
    classification: valid ? "read_only_quote_comparison" : "invalid_read_only_observation",
    valid,
    httpStatus: typeof obs.httpStatus === "number" ? obs.httpStatus : null,
    paymentRequiredHeaderPresent:
      typeof obs.paymentRequiredHeaderPresent === "boolean" ? obs.paymentRequiredHeaderPresent : null,
    bodySha256Matched,
    settlementResult: false,
    walletUsed: false,
    signingUsed: false,
    paymentMade: false,
    outsidePaidRun: true,
    quote: valid
      ? {
          blockNumber: body.blockNumber,
          amount: body.amount,
          minimum: body.minimum,
          minimumNotAboveAmount,
          router: body.router,
          originalRecipient: original.recipient,
          changedRecipient: changed.recipient,
          originalVerdict: original.verdict,
          changedVerdict: changed.verdict,
          pathCount: body.paths.length,
          hopsTotal,
        }
      : null,
    boundary:
      "Captured free read-only helper response: no wallet, no signing, no payment, no settlement and outside the paid run. The quote comparison is a read-only finding, never a settlement result.",
  };
}

export function auditRepinEvidence(evidence) {
  requireShape(evidence);
  const invariantFailures = [];
  const fail = (code) => invariantFailures.push(code);
  const { notice, upstream } = evidence;

  const productionMoved = notice.productionBefore !== notice.productionAfter;
  const testPinStable = notice.testBefore === notice.testAfter;
  const productionAfterMatchesHead = notice.productionAfter === upstream.headCommit;
  const productionBeforeMatchesBase = notice.productionBefore === upstream.baseCommit;
  const testClaimConsistent = notice.testInstanceStays === testPinStable;

  if (!productionMoved) fail("production_pin_did_not_move");
  if (!productionAfterMatchesHead) fail("production_after_does_not_match_head");
  if (!productionBeforeMatchesBase) fail("production_before_does_not_match_base");
  if (!testClaimConsistent) fail("test_pin_claim_mismatch");
  if (upstream.compareStatus !== "ahead") fail("compare_status_not_ahead");
  if (upstream.behindBy !== 0) fail("branch_not_fast_forward");
  if (upstream.aheadBy !== upstream.commits.length) fail("ahead_count_does_not_match_commits");
  if (upstream.mergeBase !== upstream.baseCommit) fail("merge_base_not_base");

  const commitShas = upstream.commits.map((c) => c.sha);
  if (new Set(commitShas).size !== commitShas.length) fail("duplicate_commit_in_range");
  if (upstream.commits[0].parents.includes(upstream.baseCommit) === false) {
    fail("first_commit_parent_not_base");
  }
  for (let i = 1; i < upstream.commits.length; i += 1) {
    if (!upstream.commits[i].parents.includes(upstream.commits[i - 1].sha)) {
      fail("commit_chain_broken");
    }
  }
  if (upstream.commits[upstream.commits.length - 1].sha !== upstream.headCommit) {
    fail("last_commit_not_head");
  }

  const frozenMatches =
    evidence.frozenPacket.packetId === FROZEN_AUTH_STATE.packetId &&
    evidence.frozenPacket.packetSha256 === FROZEN_AUTH_STATE.packetSha256 &&
    evidence.frozenPacket.packetBytes === FROZEN_AUTH_STATE.packetBytes;
  if (!frozenMatches) fail("frozen_packet_does_not_match_known_auth_state_v02");

  const protectedMap = new Map();
  for (const entry of evidence.protectedSurfaces) {
    if (protectedMap.has(entry.path)) fail(`protected_surface_duplicate:${entry.path}`);
    protectedMap.set(entry.path, entry);
  }
  const protectedMissing = [];
  const protectedChanged = [];
  for (const path of PROTECTED_SURFACES) {
    const entry = protectedMap.get(path);
    if (!entry) {
      protectedMissing.push(path);
      continue;
    }
    if (entry.blobBefore !== entry.blobAfter) protectedChanged.push(path);
  }
  for (const path of protectedMissing) fail(`protected_surface_missing:${path}`);
  for (const path of protectedChanged) fail(`protected_surface_changed:${path}`);
  const protectedSurfacesUnchanged = protectedMissing.length === 0 && protectedChanged.length === 0;

  const sharedPatches = new Map();
  for (const entry of evidence.sharedFilePatches) {
    if (!SHARED_FILES.has(entry.path)) fail(`shared_patch_unexpected_path:${entry.path}`);
    if (sharedPatches.has(entry.path)) fail(`shared_patch_duplicate:${entry.path}`);
    sharedPatches.set(entry.path, entry);
  }

  const changedPaths = new Set();
  const entries = [];
  const termsSurfaceSet = new Set(protectedChanged);
  for (const file of upstream.changedFiles) {
    if (changedPaths.has(file.path)) fail(`duplicate_changed_path:${file.path}`);
    changedPaths.add(file.path);
    if (PROTECTED_SET.has(file.path)) fail(`protected_surface_listed_as_changed:${file.path}`);

    let category = classifyChangedPath(file.path);
    let sharedPatchValid = null;
    if (category === "shared_route_file_restricted_additions") {
      const result = validateSharedPatch(file, sharedPatches.get(file.path));
      sharedPatchValid = result.ok;
      if (!result.ok) {
        fail(`shared_patch_not_restricted:${file.path}:${result.reason}`);
        category = "terms_surface";
      }
    }
    if (category === "terms_surface") termsSurfaceSet.add(file.path);

    entries.push({
      path: file.path,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      blobBefore: file.blobBefore,
      blobAfter: file.blobAfter,
      category,
      termsSurface: category === "terms_surface",
      sharedPatchRestricted: sharedPatchValid,
    });
  }

  for (const entry of evidence.sharedFilePatches) {
    if (!changedPaths.has(entry.path)) fail(`shared_patch_for_unchanged_file:${entry.path}`);
  }

  const byCategory = {};
  for (const category of CATEGORIES) byCategory[category] = 0;
  for (const entry of entries) byCategory[entry.category] += 1;

  const termsChanged = termsSurfaceSet.size > 0;
  const termsSurfaceFiles = [...termsSurfaceSet].sort();
  const nonDocWebsite = entries.filter(
    (entry) => entry.category !== "documentation" && entry.category !== "website_ui",
  );
  const nonDocWebsiteCategories = [...new Set(nonDocWebsite.map((entry) => entry.category))].sort();
  const categoriesPresent = [...new Set(entries.map((entry) => entry.category))].sort();

  const readOnlyExample = gradeReadOnlyObservation(evidence.readOnlyExampleObservation, fail);

  const pinSplitHolds =
    productionMoved &&
    productionAfterMatchesHead &&
    productionBeforeMatchesBase &&
    testPinStable &&
    testClaimConsistent;

  const claimHolds = invariantFailures.length === 0 && !termsChanged;
  const scopeNote =
    nonDocWebsite.length === 0
      ? "all changed files are documentation or website surface"
      : `range also changes non-documentation, non-website surfaces: ${nonDocWebsiteCategories.join(", ")}; none is a paid rule surface when noPaidRuleSurfaceChanged is true`;

  return {
    profile: PROFILE,
    spec: SPEC,
    auditSchema: AUDIT_SCHEMA,
    repository: evidence.repository,
    boundary: BOUNDARY,
    pins: {
      productionBefore: notice.productionBefore,
      productionAfter: notice.productionAfter,
      productionMoved,
      productionBeforeMatchesBase,
      productionAfterMatchesHead,
      testBefore: notice.testBefore,
      testAfter: notice.testAfter,
      testPinStable,
      testInstanceStaysClaimed: notice.testInstanceStays,
      testClaimConsistent,
      namedSeparately: true,
      pinSplitHolds,
    },
    upstream: {
      compareStatus: upstream.compareStatus,
      aheadBy: upstream.aheadBy,
      behindBy: upstream.behindBy,
      mergeBase: upstream.mergeBase,
      baseCommit: upstream.baseCommit,
      headCommit: upstream.headCommit,
      commits: upstream.commits.map((c) => ({
        sha: c.sha,
        parents: c.parents,
        committedAt: c.committedAt,
        message: c.message,
      })),
      changedFileCount: upstream.changedFiles.length,
      changedFiles: entries,
      classification: {
        byCategory,
        categoriesPresent,
        termsSurfaceFiles,
        termsChanged,
        protectedSurfacesUnchanged,
        protectedSurfaceCount: PROTECTED_SURFACES.length,
        protectedMissing,
        protectedChanged,
        sharedRouteFilesRestricted: entries
          .filter((entry) => SHARED_FILES.has(entry.path))
          .every((entry) => entry.sharedPatchRestricted === true),
      },
    },
    noticeScope: {
      declared: notice.claimedScope,
      strictDocsWebsiteOnly: nonDocWebsite.length === 0,
      nonDocWebsiteFiles: nonDocWebsite.map((entry) => entry.path),
      nonDocWebsiteCategories,
      categoriesPresent,
      noPaidRuleSurfaceChanged: !termsChanged,
      note: scopeNote,
    },
    frozenTable: {
      packetId: FROZEN_AUTH_STATE.packetId,
      packetSha256: FROZEN_AUTH_STATE.packetSha256,
      packetBytes: FROZEN_AUTH_STATE.packetBytes,
      packetPinMatches: frozenMatches,
      productionPin: notice.productionAfter,
      testPin: notice.testAfter,
      namedSeparately: true,
      testPinStable,
      paidRuleSurfacesChanged: termsChanged,
      protectedSurfacesUnchanged,
      frozenTableStands: frozenMatches && testPinStable && !termsChanged && protectedSurfacesUnchanged,
    },
    readOnlyExample,
    claimHolds,
    invariantFailures,
  };
}

function main(argv) {
  const idx = argv.indexOf("--evidence");
  const evidencePath = idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
  if (!evidencePath) {
    process.stderr.write("usage: repin-audit.mjs --evidence <path>\n");
    process.exitCode = 2;
    return;
  }
  let evidence;
  try {
    evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
  } catch (err) {
    process.stderr.write("repin-audit: cannot read evidence: " + (err && err.message ? err.message : err) + "\n");
    process.exitCode = 2;
    return;
  }
  let report;
  try {
    report = auditRepinEvidence(evidence);
  } catch (err) {
    process.stderr.write("repin-audit: " + (err && err.message ? err.message : err) + "\n");
    process.exitCode = 2;
    return;
  }
  process.stdout.write(canonicalJson(report) + "\n");
  process.exitCode = report.claimHolds ? 0 : 1;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main(process.argv.slice(2));
}
