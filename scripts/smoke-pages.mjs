#!/usr/bin/env node
/**
 * smoke-pages.mjs — the post-deploy proof.
 *
 * Fetches the live Pages URLs and asserts what a visitor actually gets: 200,
 * a CoreGuard title, no mojibake runs, the snapshot total on the numbers page,
 * and a working Trust Center pair. It is intentionally dependency-free (global
 * fetch) so it can run immediately after `deploy-pages` with no npm ci.
 *
 * Usage: node scripts/smoke-pages.mjs <base-url>
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function checkPage({ url, status, body, expectedTotal }) {
  const errors = [];
  if (status !== 200) errors.push(`${url}: HTTP ${status}`);
  if (/\?\?\?/.test(body)) errors.push(`${url}: contains a ??? run (encoding damage)`);
  if (url.endsWith(".json")) {
    try {
      const data = JSON.parse(body);
      if (expectedTotal && data.testsTotal !== expectedTotal) {
        errors.push(`${url}: testsTotal ${data.testsTotal} != ${expectedTotal}`);
      }
    } catch {
      errors.push(`${url}: invalid JSON`);
    }
    return errors;
  }
  if (!/<title>[^<]*CoreGuard/i.test(body)) errors.push(`${url}: title does not name CoreGuard`);
  if (url.endsWith("/NUMBERS.html") && expectedTotal && !body.includes(String(expectedTotal))) {
    errors.push(`${url}: does not state the snapshot total ${expectedTotal}`);
  }
  if (url.endsWith("/TRUST-CENTER.html") && !/TRUST-CENTER-en\.html/.test(body)) {
    errors.push(`${url}: does not link the English mirror`);
  }
  return errors;
}

const PATHS = ["/", "/NUMBERS.html", "/TRUST-CENTER.html", "/TRUST-CENTER-en.html", "/DOCS.html", "/state-snapshot.json"];

const invoked = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const base = (process.argv[2] || "").replace(/\/$/, "");
  if (!/^https?:\/\//.test(base)) {
    console.error("usage: node scripts/smoke-pages.mjs <base-url>");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(join(ROOT, "docs", "state-snapshot.json"), "utf8"));
  const errors = [];
  for (const path of PATHS) {
    const url = `${base}${path}`;
    try {
      const res = await fetch(url, { redirect: "follow" });
      const body = await res.text();
      errors.push(...checkPage({ url, status: res.status, body, expectedTotal: snapshot.testsTotal }));
      console.log(`${res.status === 200 ? "✔" : "✖"} ${path} (${res.status})`);
    } catch (e) {
      errors.push(`${url}: ${e.message}`);
      console.error(`✖ ${path}: ${e.message}`);
    }
  }
  if (errors.length) {
    for (const e of errors) console.error(`SMOKE: ${e}`);
    process.exit(1);
  }
  console.log(`SMOKE: OK — ${PATHS.length} live pages match the committed state`);
}
