import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
import { spawn } from "node:child_process";
import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import { createKeystore, generateAndAddKey, saveKeystore, revokeKey } from "../../packages/agent-commerce/prod/keystore.mjs";

function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),"cg-signsvc-")); }
function freePort(){ return new Promise((resolve,reject)=>{ const s=net.createServer(); s.listen(0,"127.0.0.1",()=>{ const p=s.address().port; s.close(err=>err?reject(err):resolve(p)); }); }); }
async function waitHealth(url, ms=5000){ const start=Date.now(); while(Date.now()-start<ms){ try { const r=await fetch(url); if(r.ok) return await r.json(); } catch {} await new Promise(r=>setTimeout(r,100)); } throw new Error("health timeout"); }

test("signing-service (local, non-exportable API): signs with encrypted keystore, never returns private key", async () => {
  const dir = tmpDir();
  const store = path.join(dir,"ks.json");
  const pass = "test-passphrase-123";
  const ks = createKeystore({ tenantId:"t1", providerId:"prov1", passphrase:pass });
  generateAndAddKey(ks,{ keyId:"k1", passphrase:pass });
  generateAndAddKey(ks,{ keyId:"k2", passphrase:pass });
  revokeKey(ks,{ keyId:"k2", reason:"compromised" });
  saveKeystore(store, ks);

  const port = await freePort();
  const svc = spawn(process.execPath, ["scripts/signing-service.mjs","--port",String(port),"--host","127.0.0.1","--store",store], { cwd: process.cwd(), env: { ...process.env, CG_KEYSTORE_PASSPHRASE: pass }, stdio:["ignore","pipe","pipe"] });
  let svcOut=""; svc.stdout.on("data",d=>svcOut+=d); svc.stderr.on("data",d=>svcOut+=d);
  try {
    await waitHealth(`http://127.0.0.1:${port}/health`);

    const payloadDigest = "sha256:abc123";
    const r = await fetch(`http://127.0.0.1:${port}/v1/sign`, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({ keyId:"k1", payloadDigest }) });
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.keyId, "k1");
    assert.equal(typeof j.signature, "string");
    assert.equal(j.publicKeyPem.includes("PRIVATE"), false);
    assert.equal("privateKeyPem" in j, false);
    assert.equal(JSON.stringify(j).includes("PRIVATE KEY"), false);

    const pub = createPublicKey(j.publicKeyPem);
    assert.equal(cryptoVerify(null, Buffer.from(payloadDigest,"utf8"), pub, Buffer.from(j.signature,"base64")), true);

    // revoked key rejected
    const r2 = await fetch(`http://127.0.0.1:${port}/v1/sign`, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({ keyId:"k2", payloadDigest }) });
    const j2 = await r2.json();
    assert.equal(j2.ok, false);
    assert.equal(j2.error, "KEY_REVOKED");

    // keys listing does not expose private material
    const rk = await fetch(`http://127.0.0.1:${port}/v1/keys`);
    const jk = await rk.json();
    assert.equal(jk.ok, true);
    assert.equal(JSON.stringify(jk).includes("PRIVATE KEY"), false);
  } finally {
    svc.kill("SIGTERM");
    await new Promise(r=>svc.on("close",()=>r()));
  }
});
