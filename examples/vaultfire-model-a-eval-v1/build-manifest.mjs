// Build manifest.json for the separate evaluation revision.
// The pin of this manifest is communicated out of band from the pinned commit.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.join(HERE, "..", "vaultfire-model-a");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");

function walk(dir, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
    else if (entry.isFile() && rel !== "manifest.json") out.push(rel);
  }
  return out;
}

const files = {};
for (const rel of walk(HERE).sort()) files[rel] = sha(fs.readFileSync(path.join(HERE, rel)));
const manifest = {
  schema: "coreguard.vf-model-a.eval-manifest/1",
  revision: "coreguard-vf-model-a-eval-v1",
  baseline: "examples/vaultfire-model-a (frozen Model A v0.7, untouched)",
  baseline_manifest_pin: sha(fs.readFileSync(path.join(BASELINE, "manifest.json"))),
  note: "Pins the separate evaluation revision files. The manifest pin is supplied out of band from the pinned commit; it is never read from inside the evidence being evaluated.",
  files,
};
const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(HERE, "manifest.json"), bytes);
console.log(`Wrote manifest.json (${Object.keys(files).length} files); pin ${sha(bytes)}`);
