import fs from "node:fs";
import path from "node:path";
import { createTrustStore, addKey, revokeKey, rotateKey, expireKeys, resolveKey, toTrustAnchors, storeDigest } from "../packages/agent-commerce/prod/key-lifecycle.mjs";

function usage() {
  console.log(`Usage:
  node scripts/key-lifecycle.mjs init --store <file> --tenant <id> --provider <id>
  node scripts/key-lifecycle.mjs add --store <file> --key-id <id> --pub <pem-file> [--status active] [--not-before <iso>] [--expires-at <iso>]
  node scripts/key-lifecycle.mjs rotate --store <file> --old <id> --new <id> --pub <pem-file> [--overlap-until <iso>]
  node scripts/key-lifecycle.mjs revoke --store <file> --key-id <id> [--reason <text>]
  node scripts/key-lifecycle.mjs expire --store <file> [--at <iso>]
  node scripts/key-lifecycle.mjs resolve --store <file> --key-id <id> [--at <iso>]
  node scripts/key-lifecycle.mjs export-anchors --store <file> [--out <file>]
  node scripts/key-lifecycle.mjs status --store <file>
Notes: local JSON trust-store file (NOT KMS/HSM). No secrets stored; public keys only.`);
}

function arg(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }
function loadStore(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function saveStore(file, store) { fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); fs.writeFileSync(file, JSON.stringify(store, null, 2) + "\n"); }
function out(obj) { console.log(JSON.stringify(obj, null, 2)); }

const cmd = process.argv[2];
if (!cmd || cmd === "--help" || cmd === "-h") { usage(); process.exit(cmd ? 0 : 1); }
const storeFile = arg("--store");
if (!storeFile && cmd !== "--help") { console.error("--store required"); process.exit(2); }

try {
  if (cmd === "init") {
    const tenant = arg("--tenant"), provider = arg("--provider");
    if (!tenant || !provider) throw new Error("--tenant and --provider required");
    const store = createTrustStore({ tenantId: tenant, providerId: provider });
    saveStore(storeFile, store);
    out({ ok: true, cmd, store: storeFile, digest: storeDigest(store) });
  } else if (cmd === "add") {
    const store = loadStore(storeFile);
    const pub = fs.readFileSync(arg("--pub"), "utf8");
    const rec = addKey(store, { keyId: arg("--key-id"), publicKeyPem: pub, status: arg("--status") || "active", notBefore: arg("--not-before"), expiresAt: arg("--expires-at") });
    saveStore(storeFile, store);
    out({ ok: true, cmd, key: rec, digest: storeDigest(store) });
  } else if (cmd === "rotate") {
    const store = loadStore(storeFile);
    const pub = fs.readFileSync(arg("--pub"), "utf8");
    const r = rotateKey(store, { oldKeyId: arg("--old"), newKeyId: arg("--new"), newPublicKeyPem: pub, overlapUntil: arg("--overlap-until") });
    saveStore(storeFile, store);
    out({ ok: true, cmd, result: r, digest: storeDigest(store) });
  } else if (cmd === "revoke") {
    const store = loadStore(storeFile);
    const r = revokeKey(store, { keyId: arg("--key-id"), reason: arg("--reason") || "revoked" });
    saveStore(storeFile, store);
    out({ ok: true, cmd, key: r, digest: storeDigest(store) });
  } else if (cmd === "expire") {
    const store = loadStore(storeFile);
    const at = arg("--at");
    const changed = expireKeys(store, { clock: at ? () => Date.parse(at) : undefined });
    saveStore(storeFile, store);
    out({ ok: true, cmd, expired: changed, digest: storeDigest(store) });
  } else if (cmd === "resolve") {
    const store = loadStore(storeFile);
    const r = resolveKey(store, { keyId: arg("--key-id"), atIso: arg("--at") });
    out({ ok: true, cmd, result: r });
  } else if (cmd === "export-anchors") {
    const store = loadStore(storeFile);
    const anchors = toTrustAnchors(store);
    const outFile = arg("--out");
    if (outFile) { fs.writeFileSync(outFile, JSON.stringify(anchors, null, 2) + "\n"); }
    out({ ok: true, cmd, anchors, out: outFile || null });
  } else if (cmd === "status") {
    const store = loadStore(storeFile);
    out({ ok: true, cmd, tenant: store.tenant_id, provider: store.provider_id, keyCount: store.keys.length, keys: store.keys.map(k => ({ key_id: k.key_id, status: k.status, expires_at: k.expires_at, rotated_to: k.rotated_to, revoked_at: k.revoked_at })), digest: storeDigest(store) });
  } else {
    console.error("unknown command: " + cmd); usage(); process.exit(2);
  }
} catch (e) {
  console.error(JSON.stringify({ ok: false, cmd, error: e.message, code: e.code || null }));
  process.exit(1);
}
