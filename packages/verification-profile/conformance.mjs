#!/usr/bin/env node
/** Standalone conformance runner for CoreGuard Verification Profile. Walks fixtures/*.json. */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runConformance, PROFILE_VERSION } from "./index.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
const cases = names.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
const report = runConformance(cases);
for (const r of report.results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  expect=${r.expect} got=${r.got}`);
console.log(`CONFORMANCE ${report.ok ? "OK" : "FAILED"} — ${report.passed}/${report.total} ${PROFILE_VERSION}; CONFORMANCE OK != VERIFIED; VERIFIED != SAFE`);
process.exit(report.ok ? 0 : 1);
