#!/usr/bin/env node
/**
 * x402-pilot-counts-validate.mjs — small validator for the draft five-row
 * counts schema (spec/x402-pilot-five-row-counts-v0.1.schema.json).
 *
 * It reads a counts document, or derives one from a CoreGuard pilot
 * evidence pack (`coreguard-x402-pilot-evidence/1`) with --from-pack.
 * It never writes to the pack and never edits pilot results.
 *
 * Usage:
 *   node scripts/x402-pilot-counts-validate.mjs <counts.json> [--json]
 *   node scripts/x402-pilot-counts-validate.mjs --from-pack <pack.json> [--json]
 *
 * Exit: 0 valid, 1 invalid, 2 usage or read error.
 * VERIFIED != SAFE, PASS != SAFE.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = join(HERE, "..", "spec", "x402-pilot-five-row-counts-v0.1.schema.json");
export const SCHEMA = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));

function typeMatches(value, type) {
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (type === "array") return Array.isArray(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "null") return value === null;
  return false;
}

function resolveRef(ref, root) {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref ${ref}`);
  return ref.slice(2).split("/").reduce((node, part) => node[part.replace(/~1/g, "/").replace(/~0/g, "~")], root);
}

function check(value, schema, path, root, errors) {
  if (schema === true || schema === undefined) return;
  if (schema === false) return void errors.push({ path, message: "no value is allowed here" });
  if (schema.$ref) return check(value, resolveRef(schema.$ref, root), path, root, errors);
  if ("const" in schema && JSON.stringify(value) !== JSON.stringify(schema.const)) {
    errors.push({ path, message: `must equal ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push({ path, message: `must be one of ${schema.enum.map((x) => JSON.stringify(x)).join(", ")}` });
  }
  if (schema.type && !typeMatches(value, schema.type)) {
    errors.push({ path, message: `must be ${schema.type}` });
    return;
  }
  if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) {
    errors.push({ path, message: `must be >= ${schema.minimum}` });
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push({ path, message: `must have length >= ${schema.minLength}` });
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push({ path, message: `must match ${schema.pattern}` });
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push({ path, message: `must have at least ${schema.minItems} items` });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push({ path, message: `must have at most ${schema.maxItems} items` });
    }
    if (schema.items) value.forEach((item, i) => check(item, schema.items, `${path}[${i}]`, root, errors));
    if (schema.contains) {
      let matched = 0;
      for (const item of value) {
        const local = [];
        check(item, schema.contains, path, root, local);
        if (local.length === 0) matched += 1;
      }
      const min = schema.minContains ?? 1;
      if (matched < min) errors.push({ path, message: `must contain at least ${min} matching item(s), found ${matched}` });
      if (typeof schema.maxContains === "number" && matched > schema.maxContains) {
        errors.push({ path, message: `must contain at most ${schema.maxContains} matching item(s), found ${matched}` });
      }
    }
  }
  if (typeMatches(value, "object")) {
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push({ path: `${path}.${key}`, message: "is required" });
    }
    const props = schema.properties ?? {};
    for (const [key, child] of Object.entries(value)) {
      const childPath = `${path}.${key}`;
      if (schema.propertyNames) {
        const local = [];
        check(key, schema.propertyNames, childPath, root, local);
        for (const e of local) errors.push({ path: childPath, message: `property name ${e.message}` });
      }
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        check(child, props[key], childPath, root, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ path: childPath, message: "is not allowed" });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        check(child, schema.additionalProperties, childPath, root, errors);
      }
    }
  }
  for (const sub of schema.allOf ?? []) check(value, sub, path, root, errors);
}

export function validateCounts(doc, schema = SCHEMA) {
  const errors = [];
  check(doc, schema, "$", schema, errors);
  return { ok: errors.length === 0, errors };
}

const snake = (label) => String(label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const isCount = (n) => typeof n === "number" && Number.isInteger(n) && n >= 0;

function rowDelta(observed, rowNumber) {
  const created = Number(observed.gateRowsAfter) - Number(observed.gateRowsBefore);
  if (!isCount(created)) throw new Error(`row ${rowNumber}: gate row counts are not a non-negative integer delta`);
  return created;
}

export function countsFromCoreGuardPack(pack) {
  if (!pack || pack.schema !== "coreguard-x402-pilot-evidence/1") throw new Error("pack schema must be coreguard-x402-pilot-evidence/1");
  if (!Array.isArray(pack.rows)) throw new Error("pack has no rows array");
  const pin = pack.pins?.coreguardCommit;
  if (typeof pin !== "string" || pin.length < 7) throw new Error("pack has no pins.coreguardCommit");
  const byRow = new Map(pack.rows.map((r) => [r.proposalRow, r]));
  const rows = [];
  for (let n = 1; n <= 5; n++) {
    const row = byRow.get(n);
    if (!row) throw new Error(`pack is missing proposalRow ${n}`);
    const o = row.observed ?? {};
    let reservations = 0;
    let signerPermits = 0;
    let paidShapedRequests = 0;
    const gatewayOutcome = {};
    if (n === 2) {
      const counts = o.outcomeCounts;
      if (!counts || typeof counts !== "object" || Object.keys(counts).length === 0) throw new Error("row 2 has no observed.outcomeCounts");
      for (const [label, value] of Object.entries(counts)) {
        if (!isCount(value)) throw new Error(`row 2 outcome count for ${label} is not a non-negative integer`);
        gatewayOutcome[snake(label)] = value;
      }
      reservations = counts.RESERVED ?? 0;
      signerPermits = o.signerCalls;
      paidShapedRequests = o.paidRequests;
    } else if (n === 4) {
      if (!Array.isArray(o.probes) || o.probes.length === 0) throw new Error("row 4 has no observed.probes");
      for (const probe of o.probes) {
        const label = snake(probe.outcome);
        gatewayOutcome[label] = (gatewayOutcome[label] ?? 0) + 1;
        if (probe.outcome === "RESERVED") reservations += 1;
        signerPermits += Number(probe.signerCalls ?? 0);
        paidShapedRequests += Number(probe.paidRequests ?? 0);
      }
    } else {
      const label = snake(o.outcome);
      gatewayOutcome[label] = (gatewayOutcome[label] ?? 0) + 1;
      if (o.outcome === "RESERVED") reservations = 1;
      signerPermits = o.signerCalls;
      paidShapedRequests = o.paidRequests;
    }
    rows.push({
      rowId: `row-${n}`,
      reservations,
      signerPermits,
      paidShapedRequests,
      gatewayOutcome,
      rowsCreated: rowDelta(o, n),
    });
  }
  return { format: "x402-five-row-counts/1", system: "coreguard", pin, rows };
}

function summarize(doc) {
  const rows = doc.rows.map((r) => {
    const outcomes = Object.entries(r.gatewayOutcome).map(([k, v]) => `${k}:${v}`).join(",") || "none";
    return `row ${r.rowId} reservations=${r.reservations} signerPermits=${r.signerPermits} paidShapedRequests=${r.paidShapedRequests} rowsCreated=${r.rowsCreated} gatewayOutcome={${outcomes}}`;
  });
  return rows.join("\n");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const out = new Error(`cannot read JSON from ${path}: ${error.message}`);
    out.usage = true;
    throw out;
  }
}

function main(argv) {
  const args = [...argv];
  const asJson = args.includes("--json");
  const rest = args.filter((a) => a !== "--json");
  try {
    let doc;
    let source;
    if (rest.length === 2 && rest[0] === "--from-pack") {
      const pack = readJson(rest[1]);
      doc = countsFromCoreGuardPack(pack);
      source = `pack ${rest[1]}`;
    } else if (rest.length === 1 && !rest[0].startsWith("--")) {
      doc = readJson(rest[0]);
      source = rest[0];
    } else {
      process.stderr.write("usage: node scripts/x402-pilot-counts-validate.mjs <counts.json> [--json]\n       node scripts/x402-pilot-counts-validate.mjs --from-pack <pack.json> [--json]\n");
      return 2;
    }
    const result = validateCounts(doc);
    if (asJson) {
      process.stdout.write(JSON.stringify({ ok: result.ok, errors: result.errors, counts: doc }, null, 2) + "\n");
    } else if (result.ok) {
      process.stdout.write(`X402-PILOT-COUNTS OK — 5 rows · system ${doc.system} · pin ${doc.pin}\n${summarize(doc)}\n`);
    } else {
      process.stdout.write(`X402-PILOT-COUNTS INVALID — ${result.errors.length} error(s) from ${source}\n`);
      for (const e of result.errors) process.stdout.write(`- ${e.path}: ${e.message}\n`);
    }
    return result.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`x402-pilot-counts-validate: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
