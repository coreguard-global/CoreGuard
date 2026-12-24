#!/usr/bin/env node
/**
 * sbom.mjs — deterministic CycloneDX 1.5 SBOM from the committed lockfile.
 *
 * No timestamps and a content-derived serial number: regenerating on the same
 * lockfile produces byte-identical output, so a release artifact never churns
 * and a diff always means the dependency graph changed. Every workspace and
 * every installed package is listed; `--check` fails when the committed SBOM
 * no longer matches package-lock.json.
 *
 * Usage: node scripts/sbom.mjs --write | --check
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function purl(name, version) {
  const scoped = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${scoped}@${version}`;
}

export function buildSbom(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const components = [];
  for (const [path, meta] of Object.entries(lock.packages || {})) {
    if (!path || meta.link || !meta.version) continue;
    const name = meta.name || (path.startsWith("node_modules/") ? path.slice("node_modules/".length) : path);
    const component = {
      type: "library",
      name,
      version: meta.version,
      purl: purl(name, meta.version),
    };
    if (typeof meta.integrity === "string" && meta.integrity.startsWith("sha512-")) {
      component.hashes = [{ alg: "SHA-512", content: Buffer.from(meta.integrity.slice(7), "base64").toString("hex") }];
    }
    if (typeof meta.license === "string" && meta.license) {
      component.licenses = [{ license: { id: meta.license } }];
    }
    components.push(component);
  }
  components.sort((a, b) => { const x = `${a.name}@${a.version}`; const y = `${b.name}@${b.version}`; return x < y ? -1 : x > y ? 1 : 0; });
  const digest = createHash("sha256").update(JSON.stringify(components)).digest("hex");
  const uuid = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${uuid}`,
    version: 1,
    metadata: {
      tools: [{ vendor: "CoreGuard", name: "sbom.mjs", version: "1.0.0" }],
      component: { type: "application", name: pkg.name, version: pkg.version },
    },
    components,
  };
}

export function validateSbom(sbom, lock) {
  const errors = [];
  if (sbom?.bomFormat !== "CycloneDX") errors.push("bomFormat must be CycloneDX");
  if (sbom?.specVersion !== "1.5") errors.push("specVersion must be 1.5");
  if (!/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sbom?.serialNumber || "")) errors.push("serialNumber is not a deterministic urn:uuid");
  const listed = new Set((sbom?.components || []).map((c) => `${c.name}@${c.version}`));
  for (const [path, meta] of Object.entries(lock?.packages || {})) {
    if (!path || meta.link || !meta.version) continue;
    const name = meta.name || (path.startsWith("node_modules/") ? path.slice("node_modules/".length) : path);
    if (!listed.has(`${name}@${meta.version}`)) errors.push(`missing component ${name}@${meta.version}`);
  }
  for (const c of sbom?.components || []) {
    if (!c.purl || !c.version) errors.push(`component ${c.name || "?"} lacks purl/version`);
  }
  return { ok: errors.length === 0, errors };
}

export function sbomPath(root = ROOT) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return join(root, "docs", "sbom", `coreguard-${pkg.version}.cdx.json`);
}

const invoked = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const write = process.argv.includes("--write");
  const check = process.argv.includes("--check");
  if (!write && !check) {
    console.error("usage: node scripts/sbom.mjs --write | --check");
    process.exit(2);
  }
  const sbom = buildSbom();
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  const verdict = validateSbom(sbom, lock);
  if (!verdict.ok) {
    for (const e of verdict.errors) console.error(`SBOM: ${e}`);
    process.exit(1);
  }
  const out = sbomPath();
  const text = JSON.stringify(sbom, null, 2) + "\n";
  if (write) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, text, "utf8");
    console.log(`SBOM: wrote ${out} (${sbom.components.length} components)`);
  } else {
    if (!existsSync(out)) {
      console.error(`SBOM: missing ${out} — run npm run sbom:write`);
      process.exit(1);
    }
    if (readFileSync(out, "utf8") !== text) {
      console.error(`SBOM: ${out} is stale — run npm run sbom:write`);
      process.exit(1);
    }
    console.log(`SBOM: OK (${sbom.components.length} components)`);
  }
}
