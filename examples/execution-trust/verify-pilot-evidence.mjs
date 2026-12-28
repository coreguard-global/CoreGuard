#!/usr/bin/env node
/**
 * Offline verifier for a prepared CoreGuard pilot evidence package.
 *
 * Uses only Node built-ins and the standalone zero-import bundle verifier.
 * It checks artifact SHA-256 digests, the bundle verdict, report readiness,
 * declared boundaries, and transcript parity without calling any service.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyBundleStandalone } from "./verify-bundle.mjs";

const MANIFEST_PROTOCOL = "CG-ET/1:PILOT-MANIFEST";
const REQUIRED_DIGEST_FILES = [
  "README.md",
  "bundle.json",
  "report.json",
  "report.md",
  "verification-package.json",
  "verification-standalone.json",
];

function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function sha256Hex(value) {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex");
}

function containsSecretMaterial(text) {
  const pemMarker = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  return text.includes(pemMarker) || /"privateKey"\s*:/.test(text) || /"secretKey"\s*:/.test(text);
}

function safeArtifactName(name) {
  return typeof name === "string" && name.length > 0 && !name.includes("/") && !name.includes("\\") && !name.includes("..");
}

/**
 * Verify a pilot evidence directory.
 * Returns a JSON-serializable verdict; never throws for malformed packets.
 */
export function verifyPilotEvidence(pilotDir) {
  const errors = [];
  const checks = {
    manifestShape: false,
    artifactDigests: false,
    bundleValid: false,
    reportReady: false,
    boundariesHonest: false,
    transcriptParity: false,
    noSecretMaterial: false,
    caseDigestMatchesReport: false,
  };
  const fail = (code, message) => errors.push({ code, message });
  const directory = resolve(String(pilotDir ?? ""));
  const manifestPath = join(directory, "pilot-manifest.json");
  let manifest = null;
  let bundleText = "";
  let bundleResult = null;
  let report = null;
  let packageTranscript = null;
  let standaloneTranscript = null;

  try {
    if (!existsSync(manifestPath)) {
      fail("MANIFEST_MISSING", "pilot-manifest.json not found");
      return { ok: false, verdict: "INVALID_PILOT_EVIDENCE_PACKAGE", checks, errors };
    }
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const manifestOk =
      manifest &&
      manifest.protocol === MANIFEST_PROTOCOL &&
      manifest.version === 1 &&
      typeof manifest.caseId === "string" &&
      manifest.caseId.length > 0 &&
      manifest.files &&
      typeof manifest.files === "object" &&
      REQUIRED_DIGEST_FILES.every((name) => typeof manifest.files[name] === "string");
    checks.manifestShape = manifestOk;
    if (!manifestOk) {
      fail("MANIFEST_INVALID", "manifest protocol, version, caseId or required file digests are invalid");
    }

    if (manifest?.files && typeof manifest.files === "object") {
      let digestsOk = true;
      for (const [name, expected] of Object.entries(manifest.files)) {
        if (!safeArtifactName(name)) {
          digestsOk = false;
          fail("ARTIFACT_NAME_INVALID", `unsafe artifact name: ${name}`);
          continue;
        }
        if (typeof expected !== "string" || !expected.startsWith("sha256:")) {
          digestsOk = false;
          fail("DIGEST_INVALID", `missing sha256 digest for ${name}`);
          continue;
        }
        const artifactPath = join(directory, name);
        if (!existsSync(artifactPath)) {
          digestsOk = false;
          fail("ARTIFACT_MISSING", `${name} is listed in the manifest but missing`);
          continue;
        }
        const actual = `sha256:${sha256Hex(readFileSync(artifactPath, "utf8"))}`;
        if (actual !== expected) {
          digestsOk = false;
          fail("DIGEST_MISMATCH", `${name} digest does not match the manifest`);
        }
      }
      checks.artifactDigests = digestsOk;
    }

    const bundlePath = join(directory, "bundle.json");
    if (existsSync(bundlePath)) {
      bundleText = readFileSync(bundlePath, "utf8");
      try {
        bundleResult = verifyBundleStandalone(JSON.parse(bundleText));
        checks.bundleValid = bundleResult.ok === true && bundleResult.verdict === "VALID_EVIDENCE_CHAIN";
        if (!checks.bundleValid) fail("BUNDLE_INVALID", "standalone verifier rejected the bundle");
      } catch (error) {
        fail("BUNDLE_UNREADABLE", error instanceof Error ? error.message : String(error));
      }
      checks.noSecretMaterial = !containsSecretMaterial(bundleText);
      if (!checks.noSecretMaterial) fail("SECRET_MATERIAL", "bundle contains secret-like key material");
    } else {
      fail("BUNDLE_MISSING", "bundle.json not found");
    }

    const reportPath = join(directory, "report.json");
    if (existsSync(reportPath)) {
      try {
        report = JSON.parse(readFileSync(reportPath, "utf8"));
        const acceptanceOk =
          report &&
          report.status === "PILOT_REPORT_READY" &&
          report.acceptance &&
          Object.keys(report.acceptance).length > 0 &&
          Object.values(report.acceptance).every((value) => value === true);
        checks.reportReady = acceptanceOk === true;
        if (!checks.reportReady) fail("REPORT_NOT_READY", "report status is not PILOT_REPORT_READY with all criteria passing");
        if (manifest && report.case) {
          const expectedCaseDigest = `sha256:${sha256Hex(canonicalJson(report.case))}`;
          checks.caseDigestMatchesReport = manifest.caseDigest === expectedCaseDigest;
          if (!checks.caseDigestMatchesReport) fail("CASE_DIGEST_MISMATCH", "manifest caseDigest does not match report.case");
        }
        const boundaries = report.boundaries ?? {};
        const manifestBoundaries = manifest?.boundaries ?? {};
        const boundaryOk =
          boundaries.networkCall === "NOT_PERFORMED" &&
          boundaries.deployment === "NOT_DEPLOYED" &&
          boundaries.externalAudit === "NOT_PERFORMED" &&
          boundaries.externalPilot === "NOT_PERFORMED" &&
          boundaries.paidPilot === "NOT_PERFORMED" &&
          boundaries.verifiedNotSafe === true &&
          manifestBoundaries.networkCall === "NOT_PERFORMED" &&
          manifestBoundaries.deployment === "NOT_DEPLOYED" &&
          manifestBoundaries.externalAudit === "NOT_PERFORMED";
        checks.boundariesHonest = boundaryOk === true;
        if (!checks.boundariesHonest) fail("BOUNDARY_MISMATCH", "report or manifest boundaries do not match the required not-performed labels");
      } catch (error) {
        fail("REPORT_UNREADABLE", error instanceof Error ? error.message : String(error));
      }
    } else {
      fail("REPORT_MISSING", "report.json not found");
    }

    const packagePath = join(directory, "verification-package.json");
    const standalonePath = join(directory, "verification-standalone.json");
    if (existsSync(packagePath) && existsSync(standalonePath)) {
      try {
        packageTranscript = JSON.parse(readFileSync(packagePath, "utf8"));
        standaloneTranscript = JSON.parse(readFileSync(standalonePath, "utf8"));
        const transitParity =
          packageTranscript.ok === true &&
          standaloneTranscript.ok === true &&
          bundleResult?.ok === true &&
          packageTranscript.verdict === standaloneTranscript.verdict &&
          packageTranscript.verdict === bundleResult.verdict &&
          packageTranscript.recordCount === bundleResult.recordCount &&
          standaloneTranscript.recordCount === bundleResult.recordCount &&
          packageTranscript.head === bundleResult.head &&
          standaloneTranscript.head === bundleResult.head;
        checks.transcriptParity = transitParity === true;
        if (!checks.transcriptParity) fail("TRANSCRIPT_MISMATCH", "package, standalone and stored transcripts do not agree");
      } catch (error) {
        fail("TRANSCRIPT_UNREADABLE", error instanceof Error ? error.message : String(error));
      }
    } else {
      fail("TRANSCRIPT_MISSING", "verification transcripts are missing");
    }
  } catch (error) {
    fail("VERIFY_FAILED", error instanceof Error ? error.message : String(error));
  }

  const ok = Object.values(checks).every(Boolean) && errors.length === 0;
  return {
    ok,
    verdict: ok ? "VALID_PILOT_EVIDENCE_PACKAGE" : "INVALID_PILOT_EVIDENCE_PACKAGE",
    caseId: manifest?.caseId ?? null,
    bundle: bundleResult
      ? {
          ok: bundleResult.ok,
          verdict: bundleResult.verdict,
          recordCount: bundleResult.recordCount,
          head: bundleResult.head,
        }
      : null,
    checks,
    errors,
    boundaries: { networkCall: "NOT_PERFORMED", verifiedNotSafe: true },
  };
}

function main() {
  const args = process.argv.slice(2);
  const dirIndex = args.indexOf("--dir");
  const pilotDir = dirIndex >= 0 ? args[dirIndex + 1] : null;
  if (!pilotDir) {
    console.error("usage: node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>");
    process.exitCode = 2;
    return;
  }
  const result = verifyPilotEvidence(pilotDir);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("verify-pilot-evidence.mjs")) main();
