import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  SPEC,
  PROFILE,
  AUDIT_SCHEMA,
  BOUNDARY,
  FROZEN_AUTH_STATE,
  PROTECTED_SURFACES,
  auditRepinEvidence,
  classifyChangedPath,
  canonicalJson,
} from "../../packages/x402/repin-audit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const EVIDENCE_PATH = join(
  REPO,
  "examples",
  "x402-issue-4293",
  "repin-audit",
  "evidence-3f64f48-to-df10aec.json",
);
const PACKET_PATH = join(REPO, "spec", "x402-auth-state-v0.2.json");

function loadEvidence() {
  return JSON.parse(readFileSync(EVIDENCE_PATH, "utf8"));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function realAudit() {
  return auditRepinEvidence(loadEvidence());
}

test("frozen auth-state packet pin matches the committed packet and audit evidence", () => {
  const evidence = loadEvidence();
  assert.equal(evidence.auditSchema, AUDIT_SCHEMA);
  assert.equal(evidence.repository, "a32116150-ctrl/verify402");
  assert.equal(evidence.notice.commentId, 8256306171);
  assert.equal(evidence.frozenPacket.packetId, FROZEN_AUTH_STATE.packetId);
  assert.equal(evidence.frozenPacket.packetSha256, FROZEN_AUTH_STATE.packetSha256);
  assert.equal(evidence.frozenPacket.packetBytes, FROZEN_AUTH_STATE.packetBytes);
  assert.equal(sha256File(PACKET_PATH), FROZEN_AUTH_STATE.packetSha256);
  assert.equal(readFileSync(PACKET_PATH).length, FROZEN_AUTH_STATE.packetBytes);
  assert.equal(evidence.protectedSurfaces.length, PROTECTED_SURFACES.length);
  assert.deepEqual(
    evidence.protectedSurfaces.map((entry) => entry.path).sort(),
    [...PROTECTED_SURFACES].sort(),
  );
  assert.throws(() => auditRepinEvidence({}), /auditSchema/);
  assert.throws(() => auditRepinEvidence({ auditSchema: AUDIT_SCHEMA }), /repository/);
});

test("real 3f64f48 -> df10aec audit holds pins and changes no paid rule surface", () => {
  const r = realAudit();
  assert.equal(r.profile, PROFILE);
  assert.equal(r.spec, SPEC);
  assert.equal(r.boundary, BOUNDARY);
  assert.equal(r.claimHolds, true);
  assert.deepEqual(r.invariantFailures, []);
  assert.equal(r.pins.productionBefore, "3f64f4805647fab046e9efd90601b51564438e09");
  assert.equal(r.pins.productionAfter, "df10aecc65c825660c44af7096bf4eb298ac0ac7");
  assert.equal(r.pins.productionMoved, true);
  assert.equal(r.pins.productionBeforeMatchesBase, true);
  assert.equal(r.pins.productionAfterMatchesHead, true);
  assert.equal(r.pins.testBefore, "3f64f4805647fab046e9efd90601b51564438e09");
  assert.equal(r.pins.testAfter, "3f64f4805647fab046e9efd90601b51564438e09");
  assert.equal(r.pins.testPinStable, true);
  assert.equal(r.pins.namedSeparately, true);
  assert.equal(r.pins.pinSplitHolds, true);
  assert.equal(r.upstream.compareStatus, "ahead");
  assert.equal(r.upstream.aheadBy, 4);
  assert.equal(r.upstream.behindBy, 0);
  assert.equal(r.upstream.commits.length, 4);
  assert.equal(r.upstream.changedFileCount, 26);
  assert.equal(r.upstream.classification.termsChanged, false);
  assert.deepEqual(r.upstream.classification.termsSurfaceFiles, []);
  assert.equal(r.upstream.classification.protectedSurfaceCount, 18);
  assert.equal(r.upstream.classification.protectedSurfacesUnchanged, true);
  assert.deepEqual(r.upstream.classification.protectedChanged, []);
  assert.deepEqual(r.upstream.classification.protectedMissing, []);
  assert.equal(r.upstream.classification.sharedRouteFilesRestricted, true);
  assert.deepEqual(r.upstream.classification.byCategory, {
    documentation: 5,
    website_ui: 10,
    version_metadata: 6,
    free_read_only_example: 1,
    tests: 2,
    shared_route_file_restricted_additions: 2,
    terms_surface: 0,
  });
  assert.equal(r.frozenTable.frozenTableStands, true);
  assert.equal(r.frozenTable.packetPinMatches, true);
  assert.equal(r.frozenTable.paidRuleSurfacesChanged, false);
  assert.equal(r.frozenTable.productionPin, r.pins.productionAfter);
  assert.equal(r.frozenTable.testPin, r.pins.testAfter);
  for (const entry of r.upstream.changedFiles) {
    assert.equal(entry.termsSurface, false, entry.path);
    if (entry.path === "src/server.mjs" || entry.path === "src/routers.mjs") {
      assert.equal(entry.sharedPatchRestricted, true);
      assert.equal(entry.deletions, 0);
    }
  }
});

test("notice scope is printed as broader than strictly docs/website, with no paid rule change", () => {
  const r = realAudit();
  assert.equal(r.noticeScope.declared, "website_and_docs_only");
  assert.equal(r.noticeScope.strictDocsWebsiteOnly, false);
  assert.equal(r.noticeScope.noPaidRuleSurfaceChanged, true);
  assert.deepEqual(r.noticeScope.nonDocWebsiteCategories, [
    "free_read_only_example",
    "shared_route_file_restricted_additions",
    "tests",
    "version_metadata",
  ]);
  assert.ok(r.noticeScope.nonDocWebsiteFiles.includes("src/swap-example.mjs"));
  assert.ok(r.noticeScope.nonDocWebsiteFiles.includes("src/server.mjs"));
  assert.ok(r.noticeScope.nonDocWebsiteFiles.includes("src/routers.mjs"));
  assert.ok(!r.noticeScope.nonDocWebsiteFiles.includes("src/recovery.mjs"));
  assert.match(r.noticeScope.note, /free_read_only_example/);
  assert.equal(classifyChangedPath("src/recovery.mjs"), "terms_surface");
  assert.equal(classifyChangedPath("src/config.mjs"), "terms_surface");
  assert.equal(classifyChangedPath("unlisted/new-paid-module.mjs"), "terms_surface");
  assert.equal(classifyChangedPath("README.md"), "documentation");
  assert.equal(classifyChangedPath("src/site/lcx.html"), "website_ui");
});

test("read-only LCX observation is a quote comparison, never a settlement result", () => {
  const r = realAudit();
  const obs = r.readOnlyExample;
  assert.equal(obs.present, true);
  assert.equal(obs.valid, true);
  assert.equal(obs.classification, "read_only_quote_comparison");
  assert.equal(obs.httpStatus, 200);
  assert.equal(obs.paymentRequiredHeaderPresent, false);
  assert.equal(obs.bodySha256Matched, true);
  assert.equal(obs.settlementResult, false);
  assert.equal(obs.walletUsed, false);
  assert.equal(obs.signingUsed, false);
  assert.equal(obs.paymentMade, false);
  assert.equal(obs.outsidePaidRun, true);
  assert.equal(obs.quote.blockNumber, 77846298);
  assert.equal(obs.quote.amount, "62701604912214129");
  assert.equal(obs.quote.minimum, "62388096887653058");
  assert.equal(obs.quote.minimumNotAboveAmount, true);
  assert.equal(obs.quote.originalVerdict, "GO");
  assert.equal(obs.quote.changedVerdict, "STOP");
  assert.notEqual(obs.quote.originalRecipient, obs.quote.changedRecipient);
  assert.equal(obs.quote.router, "0x0000000000b1ae06c96aB73FF4360d7AeAaB56F0");
  assert.equal(obs.quote.pathCount, 1);
  assert.equal(obs.quote.hopsTotal, 2);
  assert.match(obs.boundary, /never a settlement result/);
});

test("negative control: a changed payment or recovery file rejects the audit", () => {
  const evidence = clone(loadEvidence());
  const recovery = evidence.protectedSurfaces.find((entry) => entry.path === "src/recovery.mjs");
  recovery.blobAfter = "a".repeat(40);
  evidence.upstream.changedFiles.push({
    path: "src/recovery.mjs",
    status: "modified",
    additions: 1,
    deletions: 1,
    blobBefore: recovery.blobBefore,
    blobAfter: recovery.blobAfter,
  });
  evidence.upstream.changedFileCount = evidence.upstream.changedFiles.length;
  const r = auditRepinEvidence(evidence);
  assert.equal(r.claimHolds, false);
  assert.equal(r.upstream.classification.termsChanged, true);
  assert.ok(r.upstream.classification.termsSurfaceFiles.includes("src/recovery.mjs"));
  assert.ok(r.invariantFailures.includes("protected_surface_changed:src/recovery.mjs"));
  assert.ok(r.invariantFailures.includes("protected_surface_listed_as_changed:src/recovery.mjs"));
  assert.equal(r.frozenTable.paidRuleSurfacesChanged, true);
  assert.equal(r.frozenTable.frozenTableStands, false);
});

test("negative control: changed price config or omitted protected surface fails closed", () => {
  const price = clone(loadEvidence());
  const config = price.protectedSurfaces.find((entry) => entry.path === "src/config.mjs");
  config.blobAfter = "b".repeat(40);
  const rPrice = auditRepinEvidence(price);
  assert.equal(rPrice.claimHolds, false);
  assert.equal(rPrice.upstream.classification.termsChanged, true);
  assert.ok(rPrice.invariantFailures.includes("protected_surface_changed:src/config.mjs"));

  const missing = clone(loadEvidence());
  missing.protectedSurfaces = missing.protectedSurfaces.filter(
    (entry) => entry.path !== "src/openapi.mjs",
  );
  const rMissing = auditRepinEvidence(missing);
  assert.equal(rMissing.claimHolds, false);
  assert.equal(rMissing.upstream.classification.protectedSurfacesUnchanged, false);
  assert.ok(rMissing.invariantFailures.includes("protected_surface_missing:src/openapi.mjs"));
  assert.equal(rMissing.frozenTable.frozenTableStands, false);
});

test("negative control: shared route files reject paid-route additions and removals", () => {
  const paidRoute = clone(loadEvidence());
  const server = paidRoute.sharedFilePatches.find((entry) => entry.path === "src/server.mjs");
  server.patch =
    '@@ -1,1 +1,2 @@\n app.get("/ok", handler);\n+app.post("/preflight-pay", handler);';
  const file = paidRoute.upstream.changedFiles.find((entry) => entry.path === "src/server.mjs");
  file.additions = 1;
  file.deletions = 0;
  const rPaid = auditRepinEvidence(paidRoute);
  assert.equal(rPaid.claimHolds, false);
  assert.equal(rPaid.upstream.classification.termsChanged, true);
  assert.ok(rPaid.upstream.classification.termsSurfaceFiles.includes("src/server.mjs"));
  assert.ok(
    rPaid.invariantFailures.some((code) =>
      code.startsWith("shared_patch_not_restricted:src/server.mjs:"),
    ),
  );

  const removed = clone(loadEvidence());
  const server2 = removed.sharedFilePatches.find((entry) => entry.path === "src/server.mjs");
  server2.patch =
    '@@ -1,2 +1,1 @@\n-app.get("/preflight", handler);\n app.get("/ok", handler);';
  const file2 = removed.upstream.changedFiles.find((entry) => entry.path === "src/server.mjs");
  file2.additions = 0;
  file2.deletions = 1;
  const rRemoved = auditRepinEvidence(removed);
  assert.equal(rRemoved.claimHolds, false);
  assert.equal(rRemoved.upstream.classification.termsChanged, true);
  assert.ok(
    rRemoved.invariantFailures.some((code) =>
      code.startsWith("shared_patch_not_restricted:src/server.mjs:"),
    ),
  );
});

test("negative control: test-pin move breaks the pin split and frozen table", () => {
  const evidence = clone(loadEvidence());
  evidence.notice.testAfter = "c".repeat(40);
  const r = auditRepinEvidence(evidence);
  assert.equal(r.pins.testPinStable, false);
  assert.equal(r.pins.testClaimConsistent, false);
  assert.equal(r.pins.pinSplitHolds, false);
  assert.equal(r.frozenTable.testPinStable, false);
  assert.equal(r.frozenTable.frozenTableStands, false);
  assert.equal(r.claimHolds, false);
  assert.ok(r.invariantFailures.includes("test_pin_claim_mismatch"));
});

test("negative control: forged pin, frozen digest or altered read-only body fails", () => {
  const forged = clone(loadEvidence());
  forged.notice.productionAfter = "d".repeat(40);
  const rForged = auditRepinEvidence(forged);
  assert.equal(rForged.claimHolds, false);
  assert.equal(rForged.pins.productionAfterMatchesHead, false);
  assert.equal(rForged.pins.pinSplitHolds, false);
  assert.ok(rForged.invariantFailures.includes("production_after_does_not_match_head"));

  const frozen = clone(loadEvidence());
  frozen.frozenPacket.packetSha256 = "0".repeat(64);
  const rFrozen = auditRepinEvidence(frozen);
  assert.equal(rFrozen.claimHolds, false);
  assert.equal(rFrozen.frozenTable.packetPinMatches, false);
  assert.equal(rFrozen.frozenTable.frozenTableStands, false);
  assert.ok(rFrozen.invariantFailures.includes("frozen_packet_does_not_match_known_auth_state_v02"));

  const lcx = clone(loadEvidence());
  lcx.readOnlyExampleObservation.responseBodyText += " ";
  const rLcx = auditRepinEvidence(lcx);
  assert.equal(rLcx.claimHolds, false);
  assert.equal(rLcx.readOnlyExample.valid, false);
  assert.equal(rLcx.readOnlyExample.bodySha256Matched, false);
  assert.equal(rLcx.readOnlyExample.classification, "invalid_read_only_observation");
  assert.equal(rLcx.readOnlyExample.settlementResult, false);
  assert.ok(rLcx.invariantFailures.includes("read_only_example_observation_invalid"));
});

test("CLI prints one canonical PASS line and exits 0; mutated evidence exits 1", () => {
  const cli = join(REPO, "packages", "x402", "repin-audit.mjs");
  const ok = spawnSync(process.execPath, [cli, "--evidence", EVIDENCE_PATH], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(ok.status, 0, ok.stderr);
  const lines = ok.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  const report = JSON.parse(lines[0]);
  assert.equal(report.claimHolds, true);
  assert.equal(lines[0], canonicalJson(report));

  const tmp = mkdtempSync(join(tmpdir(), "cg-repin-"));
  try {
    const evidence = clone(loadEvidence());
    evidence.notice.testAfter = "e".repeat(40);
    const badPath = join(tmp, "bad-evidence.json");
    writeFileSync(badPath, JSON.stringify(evidence, null, 2) + "\n", "utf8");
    const bad = spawnSync(process.execPath, [cli, "--evidence", badPath], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(bad.status, 1);
    const badReport = JSON.parse(bad.stdout.trim());
    assert.equal(badReport.claimHolds, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
