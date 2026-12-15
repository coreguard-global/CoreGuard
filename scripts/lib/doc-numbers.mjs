/**
 * scripts/lib/doc-numbers.mjs — the ONE claim scanner for public numbers.
 *
 * Shared by the guard (test/ci/doc-numbers.test.js) and the fixer
 * (scripts/sync-doc-numbers.mjs). A guard that cannot fix and a fixer that
 * cannot guard drift apart; one scanner keeps the numbers self-healing.
 *
 * Rules: bind every claim to the committed snapshot, enumerate the scanned
 * surface from `git ls-files` (never the disk), and never rewrite a dated
 * instrument or a generated file.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO = resolve(HERE, "..", "..");
export const SNAPSHOT_REL = "docs/state-snapshot.json";

/** Dated/posted instruments + chronicles: verbatim historical claims. */
export const ALLOWED = new Set([
  "AGENTS.md",
  "docs/FINAL-REPORT-2026-09-19.md",
  "docs/FINAL-REPORT-2026-11-07-ar.md", // hardening-batch final report, 2026-11-07 (SHA-pinned to ea7e154)
  "docs/FINAL-REPORT-2026-11-07.md", // hardening-batch final report, 2026-11-07 (SHA-pinned to ea7e154)
  "docs/FINAL-REPORT-2026-11-09-ar.md", // authorized-lane delivery final report: the 2026-11-09 rehearsal + refusal facts, and the 2026-11-10 decode addendum (dated instrument; this push)
  "docs/FINAL-REPORT-2026-11-09.md", // authorized-lane delivery final report, EN mirror (dated instrument; this push)
  "docs/OWNER-DECISIONS-2026-09-19.md",
  "docs/OWNER-DECISIONS-2026-11-08.md", // owner-authorized mainnet deploy decision, 2026-11-08 (the recorded instrument; the runner reads it, not the scanner)
  "docs/adoption/README.md",
  "docs/campaign-ops-outreach-kit-2026-09-25.md",
  "docs/current-state-audit-2026-09-25.md",
  "docs/elizaos-thread-replies-record-2026-09-23.md",
  "docs/funding-one-pager-2026-09.md",
  "docs/growth-execution-2026-11-11.md", // dated instrument: funding map + Wave/SCF timing verified 2026-11-11 (this push)
  "docs/growth-execution-2026-11-12.md", // dated instrument: funding-growth instrument authored 2026-11-12 (landed c5ccb66; allowlist corrected this push - it records its own day's measured state)
  "docs/sep-receipt-semantics-draft-2026-11-11.md", // dated instrument: SEP draft authored under owner delegation 2026-11-11 (this push)
  "docs/ceo-decisions-2026-11-11.md", // dated instrument: CEO delegated decisions - Wave/x402 price/submission policy (this push)
  "docs/owner-click-runbook-2026-11-11.md", // dated instrument: owner click-runbook - possession steps (Wave/SCF/Freighter/npm-release/visibility/deploy) (this push)
  "docs/master-launch-adoption-plan-v2-2026-09-25.md",
  "docs/owner-decisions-and-claimable-facts-2026-09.md",
  "docs/phase-a-people-court-followup-draft-2026-09-25.md",
  "docs/plan-90d-repo.md",
  "docs/SCF-46-INTEREST-FORM-READY-2026-11-06.md", // dated instrument: answers prepared 2026-11-06 for the 2026-11-09 deadline; the total it cites was the measured one at its own date
  "docs/scf-evidence-packet-2026-10.md",
  "docs/scf-evidence-packet-ar-2026-10.md",
  "docs/AGENT-COMMERCE-EVIDENCE-SHOWCASE-2026-11-16.md", // dated instrument: CI-pinned measured state at its own date (2026-11-16)
  "docs/AGENT-COMMERCE-OUTREACH-PACK-2026-11-16.md", // dated instrument: outreach/evidence pack authored and measured 2026-11-16 (this push)
  "docs/AGENT-COMMERCE-PARTNER-FUNDING-ONE-PAGER-2026-11-16.md", // dated instrument: partner-funding one-pager measured 2026-11-16 (this push)
  "docs/RELEASE-NOTES-v1.2.0-DRAFT-2026-11-12.md", // dated instrument: pre-publish release-notes draft (2026-11-12), published 2026-11-13 as v1.2.0
  "docs/RELEASE-NOTES-v1.2.0.md", // dated instrument: release notes published 2026-11-13 (tag 33e5606; suite state as measured at publish)
  "docs/SCF-46-RFP2-XDR-AUDIT-SUBMISSION-2026-11-13.md", // dated SCF RFP2 XDR audit submission, 2026-11-13 (verbatim historical suite claim)
  "docs/SCF-INTEREST-FORM-2026-11-16.md", // dated SCF interest form, 2026-11-16 (verbatim historical suite claim)
  "docs/releases/0.4.0.md", // published 0.4.0 release notes, 2026-11-25 (verbatim suite state at publish)
  "docs/releases/0.5.0.md", // published 0.5.0 release notes, 2026-11-26 (verbatim suite state at publish)
  "docs/owner-execution/NPM-PUBLISH-READINESS-AND-STEPS.md", // 0.4.0 owner publish readiness instrument, 2026-11-25 (historical measured state)
  "docs/owner-execution/MCP-REGISTRY-SUBMISSION-PACK.md", // post-publish submission record, 2026-11-18 (records the listing outcome at its own date)
  "docs/GRANT-APPLICATION-STELLAR.md", // SCF #46 grant application (submitted instrument; body is verbatim at submission)
  "docs/SCF-BUILD-APPLICATION.md", // SUPERSEDED 2026-11-10; kept as the record of the earlier $50k draft (verbatim)
]);

/** Generated docs: regenerate from their module, never hand-rewrite. */
export const GENERATED = new Set([
  "docs/adoption-dashboard.md",
  "docs/TRUST-CENTER.html",
  "docs/TRUST-CENTER-en.html",
  "docs/INTEGRATION-MATRIX.md",
  "docs/INTEGRATION-MATRIX-en.md",
  "docs/INVESTOR-ONE-PAGER.md",
  "docs/INVESTOR-ONE-PAGER-en.md",
  "docs/CONTRIBUTOR-FUNNEL.md",
  "docs/CONTRIBUTOR-FUNNEL-en.md",
  "docs/ISSUE-TRIAGE.md",
]);

/** Claim shapes the repo actually writes. `npm` is a real qualifier:
 *  "2168 / 2168 npm tests" shipped stale and escaped the older shapes. */
export const SHAPES = [
  /(\d{3,4})\s*\/\s*(\d{3,4})\s+(?:unit\/integration\s+|engine\s+|suite\s+|adversarial\s+|repo\s+|npm\s+)*tests/gi,
  /\b(\d{3,4})\s+(?:unit\/integration\s+|engine\s+|suite\s+|adversarial\s+|repo\s+|npm\s+)*tests\b/g,
  /\btests?\s*[:=]\s*(\d{3,4})\b/gi,
  /(\d{3,4})\s*\/\s*(\d{3,4})\s+(?:pass|passing)\b/gi,
  /ℹ\s+tests\s+(\d{3,4})/g,
];

/** SHAPES[3] is the "N / N pass" form. testsTotal is pass + skipped (named
 *  environment skips are part of the denominator, see scripts/run-tests.mjs),
 *  so a slash form that puts the TOTAL on both sides asserts every test
 *  passed. That wording is banned in live docs; the fixer rewrites it to the
 *  neutral total. A pass/skip split may be quoted only as a dated,
 *  host-specific run result (skips depend on the host: Python version, IPv6). */
export const PASS_SHAPE_INDEX = 3;

export function normalizeForScan(line) {
  return String(line).replace(/[`*_~]/g, "").replace(/\u00a0/g, " ");
}

export function scanContent(relPath, content) {
  const offenders = [];
  const lines = String(content).split(/\r?\n/);
  lines.forEach((line, i) => {
    const scannable = normalizeForScan(line);
    SHAPES.forEach((shape, shapeIndex) => {
      const rx = new RegExp(shape.source, shape.flags);
      let m;
      while ((m = rx.exec(scannable)) !== null) {
        offenders.push({
          file: relPath,
          line: i + 1,
          shape: shapeIndex,
          claim: m[0].trim().replace(/\s+/g, " "),
          numbers: m.slice(1).filter(Boolean).map(Number),
        });
      }
    });
  });
  return offenders;
}

export function listScannerFiles(repo = DEFAULT_REPO) {
  const out = execFileSync("git", ["ls-files", "*.md", "*.html"], { cwd: repo, encoding: "utf8" })
    .split("\n").map((s) => s.trim()).filter(Boolean);
  const md = out.filter((f) =>
    f === "README.md" ||
    (f.startsWith("docs/") && f.endsWith(".md") && f !== "docs/STATUS.md")
  );
  return md.concat(out.filter((f) => f === "index.html"));
}

export function readSnapshot(repo = DEFAULT_REPO) {
  return JSON.parse(readFileSync(join(repo, SNAPSHOT_REL), "utf8"));
}

const BOUNDARY_NUM = /\b(\d{3,5})\s+files\b/gi;

function isBoundaryLine(line) {
  return /(boundary|audit|violations?|scanned|state-snapshot|snapshot)/i.test(line) ||
    (/\btests?\b/i.test(line) && /\bfiles\b/i.test(line));
}

export function boundaryClaims(relPath, content, filesScanned) {
  const offenders = [];
  const lines = String(content).split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!isBoundaryLine(line)) return;
    const scannable = normalizeForScan(line);
    const rx = new RegExp(BOUNDARY_NUM.source, BOUNDARY_NUM.flags);
    let m;
    while ((m = rx.exec(scannable)) !== null) {
      const n = Number(m[1]);
      if (n !== filesScanned) {
        offenders.push({ file: relPath, line: i + 1, kind: "boundary", claim: m[0], numbers: [n], expected: filesScanned });
      }
    }
  });
  return offenders;
}

const DOCS_TRIPLE = /(\d+)\s+executed\s*[·,]\s*(\d+)\s+skip-listed\s*[·,]\s*(\d+)\s+docs covered/gi;
const DOCS_SLASH = /\b(\d+)\/(\d+)\/(\d+)\b/g;

export function docsNodeClaims(relPath, content, docsNode) {
  const offenders = [];
  const want = [docsNode.executed, docsNode.skipListed, docsNode.docsCovered];
  const lines = String(content).split(/\r?\n/);
  lines.forEach((line, i) => {
    const scannable = normalizeForScan(line);
    let m;
    const rx1 = new RegExp(DOCS_TRIPLE.source, DOCS_TRIPLE.flags);
    while ((m = rx1.exec(scannable)) !== null) {
      const got = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (got.some((n, k) => n !== want[k])) {
        offenders.push({ file: relPath, line: i + 1, kind: "docs-node", claim: m[0], numbers: got, expected: want });
      }
    }
    if (/docs-node/i.test(scannable)) {
      const rx2 = new RegExp(DOCS_SLASH.source, DOCS_SLASH.flags);
      while ((m = rx2.exec(scannable)) !== null) {
        const got = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (got.some((n, k) => n !== want[k])) {
          offenders.push({ file: relPath, line: i + 1, kind: "docs-node", claim: m[0], numbers: got, expected: want });
        }
      }
    }
  });
  return offenders;
}

/** Every fact drift in a live doc: test total, boundary, docs-node. */
export function scanDocFacts(repo = DEFAULT_REPO) {
  const snap = readSnapshot(repo);
  const total = Number(snap.testsTotal);
  const files = Number(snap.boundaryAudit?.filesScanned);
  const docsNode = snap.docsNode || {};
  const offenders = [];
  for (const f of listScannerFiles(repo)) {
    if (ALLOWED.has(f)) continue;
    const content = readFileSync(join(repo, f), "utf8");
    for (const h of scanContent(f, content)) {
      if (h.shape === PASS_SHAPE_INDEX) {
        // "N / N pass" with skips in N is never a true statement, even when
        // both numbers equal the snapshot total.
        offenders.push({ ...h, kind: "pass-wording", expected: total });
        continue;
      }
      if (h.numbers.length === 0 || h.numbers.some((n) => n !== total)) {
        offenders.push({ ...h, kind: "tests", expected: total });
      }
    }
    if (Number.isInteger(files)) offenders.push(...boundaryClaims(f, content, files));
    if (Number.isInteger(docsNode.executed)) offenders.push(...docsNodeClaims(f, content, docsNode));
  }
  return offenders;
}

/** Rewrite every claim-shaped number from the snapshot. */
export function rewriteContent(relPath, content, snap) {
  const total = String(snap.testsTotal);
  const files = String(snap.boundaryAudit?.filesScanned ?? "");
  const docsNode = snap.docsNode || {};
  const lines = String(content).split(/\r?\n/);
  const out = lines.map((line) => {
    let next = line;
    SHAPES.forEach((shape, shapeIndex) => {
      const rx = new RegExp(shape.source, shape.flags);
      if (shapeIndex === PASS_SHAPE_INDEX) {
        // Never rewrite to another slash form: the total alone is the fact.
        next = next.replace(rx, () => `${total} tests`);
      } else {
        next = next.replace(rx, (m) => m.replace(/\d{3,4}/g, total));
      }
    });
    if (files && isBoundaryLine(next)) {
      next = next.replace(new RegExp(BOUNDARY_NUM.source, BOUNDARY_NUM.flags), (m, n) => m.replace(n, files));
    }
    if (Number.isInteger(docsNode.executed)) {
      next = next.replace(new RegExp(DOCS_TRIPLE.source, DOCS_TRIPLE.flags),
        () => `${docsNode.executed} executed · ${docsNode.skipListed} skip-listed · ${docsNode.docsCovered} docs covered`);
      if (/docs-node/i.test(next)) {
        next = next.replace(new RegExp(DOCS_SLASH.source, DOCS_SLASH.flags),
          () => `${docsNode.executed}/${docsNode.skipListed}/${docsNode.docsCovered}`);
      }
    }
    return next;
  });
  return out.join("\n");
}
