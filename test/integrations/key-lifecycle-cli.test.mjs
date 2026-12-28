import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "cg-keylife-")); }
function run(args, cwd) {
  const r = spawnSync(process.execPath, [path.resolve("scripts/key-lifecycle.mjs"), ...args], { cwd, encoding: "utf8" });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
function writePem(dir, name) {
  const { publicKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" });
  const p = path.join(dir, name);
  fs.writeFileSync(p, pem);
  return p;
}

test("key-lifecycle CLI: init/add/rotate/revoke/resolve/export", () => {
  const dir = tmp();
  const store = path.join(dir, "trust.json");
  const pub1 = writePem(dir, "k1.pem");
  const pub2 = writePem(dir, "k2.pem");

  let r = run(["init","--store",store,"--tenant","t1","--provider","prov1"], process.cwd());
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.out).ok, true);

  r = run(["add","--store",store,"--key-id","k1","--pub",pub1], process.cwd());
  assert.equal(r.status, 0);

  r = run(["rotate","--store",store,"--old","k1","--new","k2","--pub",pub2,"--overlap-until","2099-01-01T00:00:00Z"], process.cwd());
  assert.equal(r.status, 0);
  const rot = JSON.parse(r.out);
  assert.equal(rot.result.new.key_id, "k2");

  r = run(["resolve","--store",store,"--key-id","k2"], process.cwd());
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.out).result.ok, true);

  r = run(["revoke","--store",store,"--key-id","k1","--reason","compromised"], process.cwd());
  assert.equal(r.status, 0);

  r = run(["resolve","--store",store,"--key-id","k1"], process.cwd());
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.out).result.ok, false);

  const anchorsOut = path.join(dir, "anchors.json");
  r = run(["export-anchors","--store",store,"--out",anchorsOut], process.cwd());
  assert.equal(r.status, 0);
  const anchors = JSON.parse(fs.readFileSync(anchorsOut, "utf8"));
  assert.equal(anchors.k2.status, "active");
  assert.equal(anchors.k1.status, "revoked");
});
