#!/usr/bin/env node
/**
 * Joint replayable fixture table: CoreGuard VAR/1, Prokura and Correctover.
 *
 * One table over offline signature/integrity rows only, as proposed in
 * agentic-commerce-protocol#329 comment 8093579243. Reads
 * spec/three-way-joint-fixture-table-v0.1.json and checks:
 *   1. Every row names its layer, participant, evidence_kind, native VAR/1
 *      flag, replay command, licence, credit and annotation.
 *   2. Only CoreGuard VAR/1 rows may claim native VAR/1 fixture status. Every
 *      Correctover row is annotated verifier-divergence evidence feeding the
 *      three-way boundary tests, never a native VAR/1 fixture, and carries
 *      per-vector divergence annotations.
 *   3. Prokura and Correctover rows stay pinned to their credit specs: paths,
 *      file counts, tree digests, licences and source comments agree.
 *   4. The three-way boundary matrix points at both credit specs and neither
 *      hosted gate is credited by an offline artifact.
 *
 * Optional --prokura-dir and --correctover-dir verify local checkouts through
 * the two credit checkers. CoreGuard CI never clones upstream and never runs
 * participant code. Credit is not endorsement, adoption or partnership.
 *
 * Usage: node examples/three-way-boundary/joint-fixture-table.mjs [--json]
 *          [--prokura-dir <checkout>] [--correctover-dir <checkout>]
 * Exit: 0 OK, 1 mismatch, 2 usage/read error.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COMMANDS as PROKURA_COMMANDS,
  CREDIT_PATH as PROKURA_CREDIT_PATH,
  CREDIT_REL as PROKURA_CREDIT_REL,
  PROKURA_REPO,
  verifyCheckout as verifyProkuraCheckout,
} from "./prokura-fixtures.mjs";
import {
  CORRECTOVER_COMMIT,
  CORRECTOVER_EVIDENCE_KIND,
  CORRECTOVER_FEEDS,
  CORRECTOVER_REPO,
  CREDIT_PATH as CORRECTOVER_CREDIT_PATH,
  CREDIT_REL as CORRECTOVER_CREDIT_REL,
  verifyCheckout as verifyCorrectoverCheckout,
} from "./correctover-vectors.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.join(HERE, "..", "..");
export const TABLE_REL = "spec/three-way-joint-fixture-table-v0.1.json";
export const TABLE_PATH = path.join(REPO, TABLE_REL);
export const TABLE_SPEC = "CG-THREE-WAY-JOINT-FIXTURE-TABLE/1";
export const MATRIX_PATH = path.join(REPO, "spec", "three-way-boundary-matrix-v0.1.json");
export const LAYER = "offline_signature_integrity";
export const FEEDS = CORRECTOVER_FEEDS;
export const CORRECTOVER_ANNOTATION_RE = /not\b.*native VAR\/1 fixture/i;
const HEX64 = /^[0-9a-f]{64}$/;

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Check the joint table against the credit specs and the boundary matrix. */
export function checkJointTable(table, { prokuraCredit, correctoverCredit, matrix, repo = REPO } = {}) {
  const issues = [];
  if (!table || typeof table !== "object") return ["TABLE_MISSING"];
  if (table.spec !== TABLE_SPEC) issues.push("TABLE_SPEC_MISMATCH");
  if (table.layer !== LAYER) issues.push("TABLE_LAYER_NOT_OFFLINE");
  if (table.feeds !== FEEDS) issues.push("TABLE_FEEDS_MISMATCH");
  if (typeof table.status !== "string" || !/8093579243/.test(table.status)) issues.push("TABLE_SOURCE_MISSING");
  if (typeof table.status !== "string" || !/no participant fixture bytes/i.test(table.status)) issues.push("TABLE_NO_COPY_NOTE_MISSING");
  if (!Array.isArray(table.annotation_rules) || !table.annotation_rules.some((r) => /never a native VAR\/1 fixture|not a native VAR\/1 fixture/i.test(r))) {
    issues.push("TABLE_ANNOTATION_RULE_MISSING");
  }

  const participants = Array.isArray(table.participants) ? table.participants : [];
  const byId = new Map(participants.map((p) => [p?.id, p]));
  for (const id of ["coreguard", "prokura", "correctover"]) {
    if (!byId.has(id)) issues.push("PARTICIPANT_MISSING:" + id);
  }
  const pvPart = byId.get("prokura");
  if (pvPart) {
    if (pvPart.credit_spec !== PROKURA_CREDIT_REL) issues.push("PARTICIPANT_CREDIT_SPEC_MISMATCH:prokura");
    if (pvPart.repo !== PROKURA_REPO) issues.push("PARTICIPANT_REPO_MISMATCH:prokura");
    if (pvPart.native_var1_fixture !== false) issues.push("PARTICIPANT_CLAIMS_NATIVE_VAR1:prokura");
    if (pvPart.evidence_kind !== "native_prokura_format_fixture") issues.push("PARTICIPANT_EVIDENCE_KIND_MISMATCH:prokura");
    if (prokuraCredit && pvPart.commit !== prokuraCredit.upstream?.commit) issues.push("PARTICIPANT_COMMIT_MISMATCH:prokura");
    if (prokuraCredit && pvPart.license !== prokuraCredit.upstream?.license) issues.push("PARTICIPANT_LICENSE_MISMATCH:prokura");
  }
  const cvPart = byId.get("correctover");
  if (cvPart) {
    if (cvPart.credit_spec !== CORRECTOVER_CREDIT_REL) issues.push("PARTICIPANT_CREDIT_SPEC_MISMATCH:correctover");
    if (cvPart.repo !== CORRECTOVER_REPO) issues.push("PARTICIPANT_REPO_MISMATCH:correctover");
    if (cvPart.commit !== CORRECTOVER_COMMIT) issues.push("PARTICIPANT_COMMIT_MISMATCH:correctover");
    if (cvPart.native_var1_fixture !== false) issues.push("PARTICIPANT_CLAIMS_NATIVE_VAR1:correctover");
    if (cvPart.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("PARTICIPANT_EVIDENCE_KIND_MISMATCH:correctover");
    if (typeof cvPart.annotation !== "string" || !CORRECTOVER_ANNOTATION_RE.test(cvPart.annotation)) {
      issues.push("PARTICIPANT_ANNOTATION_MISSING:correctover");
    }
  }
  const cgPart = byId.get("coreguard");
  if (cgPart) {
    if (cgPart.native_var1_fixture !== true) issues.push("PARTICIPANT_NOT_NATIVE_VAR1:coreguard");
    if (cgPart.evidence_kind !== "native_var1_fixture") issues.push("PARTICIPANT_EVIDENCE_KIND_MISMATCH:coreguard");
  }

  const rows = Array.isArray(table.rows) ? table.rows : [];
  if (rows.length === 0) issues.push("ROWS_MISSING");
  const rowIds = rows.map((r) => r?.id);
  if (new Set(rowIds).size !== rowIds.length) issues.push("DUPLICATE_ROW_ID");
  let nativeCount = 0;
  for (const row of rows) {
    const label = String(row?.id ?? "?");
    for (const field of ["participant", "layer", "evidence_kind", "feeds", "fixture", "expected", "replay", "license", "credit", "annotation"]) {
      if (typeof row?.[field] !== "string" || row[field].length === 0) issues.push(`ROW_FIELD_MISSING:${label}:${field}`);
    }
    if (typeof row?.native_var1_fixture !== "boolean") issues.push("ROW_NATIVE_FLAG_MISSING:" + label);
    if (row?.layer !== LAYER) issues.push("ROW_LAYER_NOT_OFFLINE:" + label);
    if (row?.feeds !== FEEDS) issues.push("ROW_FEEDS_MISMATCH:" + label);
    if (!byId.has(row?.participant)) issues.push("ROW_PARTICIPANT_UNKNOWN:" + label);
    if (row?.native_var1_fixture === true) {
      nativeCount += 1;
      if (row?.participant !== "coreguard") issues.push("NON_NATIVE_CLAIMS_VAR1:" + label);
      if (row?.evidence_kind !== "native_var1_fixture") issues.push("NATIVE_ROW_EVIDENCE_KIND_MISMATCH:" + label);
    }
    if (row?.participant === "coreguard") {
      if (row?.native_var1_fixture !== true) issues.push("CORE_GUARD_ROW_NOT_NATIVE_VAR1:" + label);
      if (typeof row?.fixture !== "string" || !fs.existsSync(path.join(repo, row.fixture))) {
        issues.push("CORE_GUARD_FIXTURE_MISSING:" + label);
      }
      if (row?.source_spec !== null) issues.push("CORE_GUARD_SOURCE_SPEC_NOT_NULL:" + label);
    }
    if (row?.participant === "prokura") {
      if (row?.evidence_kind !== "native_prokura_format_fixture") issues.push("PROKURA_EVIDENCE_KIND_MISMATCH:" + label);
      if (row?.source_spec !== PROKURA_CREDIT_REL) issues.push("PROKURA_ROW_SOURCE_SPEC_MISMATCH:" + label);
      if (row?.license !== "Apache-2.0") issues.push("PROKURA_ROW_LICENSE_MISMATCH:" + label);
      if (typeof row?.replay !== "string" || !row.replay.includes(PROKURA_COMMANDS.typescript) || !row.replay.includes(PROKURA_COMMANDS.python)) {
        issues.push("PROKURA_ROW_REPLAY_MISMATCH:" + label);
      }
      if (prokuraCredit) {
        const creditRow = (prokuraCredit.rows ?? []).find((r) => r.path === row.fixture);
        if (!creditRow || creditRow.tree_sha256 !== row.tree_sha256 || creditRow.files !== row.files) {
          issues.push("PROKURA_ROW_PIN_MISMATCH:" + label);
        }
      }
    }
    if (row?.participant === "correctover") {
      if (row?.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("CORRECTOVER_EVIDENCE_KIND_MISMATCH:" + label);
      if (row?.native_var1_fixture !== false) issues.push("CORRECTOVER_ROW_CLAIMS_NATIVE_VAR1:" + label);
      if (row?.source_spec !== CORRECTOVER_CREDIT_REL) issues.push("CORRECTOVER_ROW_SOURCE_SPEC_MISMATCH:" + label);
      if (typeof row?.annotation !== "string" || !CORRECTOVER_ANNOTATION_RE.test(row.annotation)) {
        issues.push("CORRECTOVER_ROW_ANNOTATION_MISSING:" + label);
      }
      if (typeof row?.credit !== "string" || !row.credit.includes("8093579243")) issues.push("CORRECTOVER_ROW_CREDIT_MISSING:" + label);
      if (!HEX64.test(String(row?.tree_sha256 ?? ""))) issues.push("CORRECTOVER_ROW_DIGEST_INVALID:" + label);
      if (correctoverCredit) {
        const creditRow = (correctoverCredit.rows ?? []).find((r) => r.path === row.fixture);
        if (
          !creditRow ||
          creditRow.tree_sha256 !== row.tree_sha256 ||
          creditRow.files !== row.files ||
          creditRow.license !== row.license ||
          creditRow.evidence_kind !== row.evidence_kind ||
          creditRow.native_var1_fixture !== false ||
          creditRow.replay !== row.replay
        ) {
          issues.push("CORRECTOVER_ROW_PIN_MISMATCH:" + label);
        }
      }
    }
  }
  if (nativeCount === 0) issues.push("NATIVE_VAR1_ROW_MISSING");

  if (prokuraCredit) {
    const pvRows = rows.filter((r) => r.participant === "prokura");
    if (pvRows.length !== (prokuraCredit.rows ?? []).length) issues.push("PROKURA_ROW_COUNT_MISMATCH");
  }
  if (correctoverCredit) {
    const cvRows = rows.filter((r) => r.participant === "correctover");
    if (cvRows.length !== (correctoverCredit.rows ?? []).length) issues.push("CORRECTOVER_ROW_COUNT_MISMATCH");
    const annotations = Array.isArray(table.correctover_divergence_annotations) ? table.correctover_divergence_annotations : [];
    if (annotations.length !== (correctoverCredit.divergence_annotations ?? []).length) {
      issues.push("DIVERGENCE_ANNOTATION_COUNT_MISMATCH");
    }
    const annIds = annotations.map((a) => a?.id);
    if (new Set(annIds).size !== annIds.length) issues.push("DUPLICATE_DIVERGENCE_ANNOTATION_ID");
    for (const annotation of annotations) {
      const label = String(annotation?.id ?? "?");
      const source = (correctoverCredit.divergence_annotations ?? []).find((a) => a.id === annotation?.id);
      if (
        !source ||
        source.path !== annotation.path ||
        source.sha256 !== annotation.sha256 ||
        source.vector !== annotation.vector ||
        source.set !== annotation.set
      ) {
        issues.push("DIVERGENCE_ANNOTATION_MISMATCH:" + label);
      }
      if (annotation?.native_var1_fixture !== false) issues.push("DIVERGENCE_ANNOTATION_CLAIMS_NATIVE_VAR1:" + label);
      if (annotation?.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("DIVERGENCE_ANNOTATION_EVIDENCE_KIND_MISMATCH:" + label);
      if (annotation?.feeds !== FEEDS) issues.push("DIVERGENCE_ANNOTATION_FEEDS_MISMATCH:" + label);
      if (typeof annotation?.sha256 !== "string" || !HEX64.test(annotation.sha256)) issues.push("DIVERGENCE_ANNOTATION_DIGEST_INVALID:" + label);
      const owner = rows.find(
        (r) => r.participant === "correctover" && typeof r.fixture === "string" && typeof annotation?.path === "string" && annotation.path.startsWith(r.fixture),
      );
      if (!owner) issues.push("DIVERGENCE_ANNOTATION_NOT_IN_ROWS:" + label);
    }
  }

  if (matrix !== undefined && matrix !== null) {
    const offline = (matrix.layers ?? []).find((l) => l.id === LAYER);
    const cvOffline = (offline?.participants ?? []).find((p) => p.stack === "Correctover");
    const pvOffline = (offline?.participants ?? []).find((p) => p.stack === "Prokura");
    if (!cvOffline) issues.push("MATRIX_CORRECTOVER_MISSING");
    else {
      if (cvOffline.fixture_credit !== CORRECTOVER_CREDIT_REL) issues.push("MATRIX_CORRECTOVER_CREDIT_MISMATCH");
      if (cvOffline.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("MATRIX_CORRECTOVER_EVIDENCE_KIND_MISMATCH");
      if (cvOffline.native_var1_fixture !== false) issues.push("MATRIX_CORRECTOVER_CLAIMS_NATIVE_VAR1");
      if (cvOffline.feeds !== FEEDS) issues.push("MATRIX_CORRECTOVER_FEEDS_MISMATCH");
    }
    if (!pvOffline) issues.push("MATRIX_PROKURA_MISSING");
    else if (pvOffline.fixture_credit !== PROKURA_CREDIT_REL) issues.push("MATRIX_PROKURA_CREDIT_MISMATCH");
    for (const layer of matrix.layers ?? []) {
      if (layer.id === LAYER) continue;
      for (const participant of layer.participants ?? []) {
        if (/^(Prokura|Correctover)/.test(participant.stack ?? "") && participant.covered_by_offline_verifiers !== false) {
          issues.push("MATRIX_HOSTED_GATE_CREDITED:" + participant.stack);
        }
      }
    }
  }
  return issues;
}

export function summarize(table) {
  const rows = table.rows ?? [];
  const byParticipant = {};
  const byEvidenceKind = {};
  for (const row of rows) {
    byParticipant[row.participant] = (byParticipant[row.participant] ?? 0) + 1;
    byEvidenceKind[row.evidence_kind] = (byEvidenceKind[row.evidence_kind] ?? 0) + 1;
  }
  return {
    rows: rows.length,
    by_participant: byParticipant,
    by_evidence_kind: byEvidenceKind,
    native_var1_rows: rows.filter((r) => r.native_var1_fixture === true).map((r) => r.id),
    native_var1_rows_outside_coreguard: rows.filter((r) => r.native_var1_fixture === true && r.participant !== "coreguard").map((r) => r.id),
    correctover_rows: rows.filter((r) => r.participant === "correctover").length,
    correctover_native_var1_rows: rows.filter((r) => r.participant === "correctover" && r.native_var1_fixture === true).length,
    divergence_annotations: (table.correctover_divergence_annotations ?? []).length,
  };
}

function usage() {
  process.stderr.write("usage: joint-fixture-table.mjs [--json] [--prokura-dir <checkout>] [--correctover-dir <checkout>]\n");
  return 2;
}

function main(argv) {
  let json = false;
  let prokuraDir = null;
  let correctoverDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--prokura-dir" || arg === "--correctover-dir") {
      const value = argv[i + 1];
      i += 1;
      if (!value) return usage();
      if (arg === "--prokura-dir") prokuraDir = path.resolve(value);
      else correctoverDir = path.resolve(value);
    } else return usage();
  }
  let table;
  let matrix;
  let prokuraCredit;
  let correctoverCredit;
  try {
    table = readJson(TABLE_PATH);
    matrix = readJson(MATRIX_PATH);
    prokuraCredit = readJson(PROKURA_CREDIT_PATH);
    correctoverCredit = readJson(CORRECTOVER_CREDIT_PATH);
  } catch (error) {
    process.stderr.write("cannot read input: " + error.message + "\n");
    return 2;
  }
  const issues = checkJointTable(table, { prokuraCredit, correctoverCredit, matrix });
  const checkouts = { prokura: null, correctover: null };
  if (prokuraDir) {
    const result = verifyProkuraCheckout(prokuraDir, prokuraCredit);
    issues.push(...result.issues);
    checkouts.prokura = { ok: result.issues.length === 0, dir: prokuraDir, ...result.facts };
  }
  if (correctoverDir) {
    const result = verifyCorrectoverCheckout(correctoverDir, correctoverCredit);
    issues.push(...result.issues);
    checkouts.correctover = { ok: result.issues.length === 0, dir: correctoverDir, ...result.facts };
  }
  const counts = summarize(table);
  const result = {
    ok: issues.length === 0,
    issues,
    spec: table.spec,
    layer: table.layer,
    feeds: table.feeds,
    source_thread: table.source_thread ?? null,
    participants: (table.participants ?? []).map((p) => ({
      id: p.id,
      repo: p.repo ?? null,
      commit: p.commit ?? null,
      license: p.license ?? null,
      evidence_kind: p.evidence_kind,
      native_var1_fixture: p.native_var1_fixture,
      credit_spec: p.credit_spec ?? null,
    })),
    counts,
    rows: (table.rows ?? []).map((r) => ({
      id: r.id,
      participant: r.participant,
      fixture: r.fixture,
      evidence_kind: r.evidence_kind,
      native_var1_fixture: r.native_var1_fixture,
      feeds: r.feeds,
    })),
    divergence_annotations: table.correctover_divergence_annotations ?? [],
    checkouts,
    boundary:
      "One replayable table over offline signature/integrity rows only. Correctover rows are verifier-divergence evidence feeding the three-way boundary tests, not native VAR/1 fixtures. No participant fixture bytes are copied and no participant code is run. Hosted gate decisions, clock correctness, delivery, rail settlement and authority stay outside. Credit is not endorsement, adoption, certification or partnership.",
  };
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    process.stdout.write(
      "JOINT-FIXTURE-TABLE: " + (result.ok ? "PASS" : "FAIL") + "\n" +
        "  rows: " + counts.rows + " (" + Object.entries(counts.by_participant).map(([k, v]) => k + "=" + v).join(", ") + ")\n" +
        "  evidence kinds: " + Object.entries(counts.by_evidence_kind).map(([k, v]) => k + "=" + v).join(", ") + "\n" +
        "  native VAR/1 rows: " + counts.native_var1_rows.join(", ") + "; outside CoreGuard: " + counts.native_var1_rows_outside_coreguard.length + "\n" +
        "  Correctover rows: " + counts.correctover_rows + " divergence evidence (" + counts.divergence_annotations + " per-vector annotations), native VAR/1 rows: " + counts.correctover_native_var1_rows + "\n" +
        (prokuraDir || correctoverDir
          ? "  checkouts: prokura " + (checkouts.prokura ? (checkouts.prokura.ok ? "MATCH" : "MISMATCH") : "not checked") +
            ", correctover " + (checkouts.correctover ? (checkouts.correctover.ok ? "MATCH" : "MISMATCH") : "not checked") + "\n"
          : "") +
        (result.ok ? "" : "  issues: " + issues.join("; ") + "\n"),
    );
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
