#!/usr/bin/env node
/**
 * signing-service.mjs
 * Local sign-only service (free KMS-like simulation).
 * Private key is decrypted in-memory for signing; NEVER returned by API.
 * NOT a managed KMS/HSM. No IAM, no HSM, no cloud custody.
 */
import http from "node:http";
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import { loadKeystore, decryptPrivateKey, resolvePublicKey } from "../packages/agent-commerce/prod/keystore.mjs";

function arg(name){ const i=process.argv.indexOf(name); return i>=0 ? process.argv[i+1] : undefined; }
const port = Number(arg("--port") || process.env.PORT || 8790);
const host = arg("--host") || "127.0.0.1";
const storePath = arg("--store");
const passphrase = process.env.CG_KEYSTORE_PASSPHRASE || arg("--passphrase");
if(!storePath) { console.error("--store required"); process.exit(2); }
if(!passphrase) { console.error("CG_KEYSTORE_PASSPHRASE (or --passphrase) required"); process.exit(2); }

function json(res, code, obj){ const b=Buffer.from(JSON.stringify(obj)); res.writeHead(code,{"content-type":"application/json","content-length":b.length}); res.end(b); }
async function readBody(req){ const chunks=[]; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString("utf8"); }

const server = http.createServer(async (req,res)=>{
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    if (req.method==="GET" && url.pathname==="/health") return json(res,200,{ok:true,service:"signing-service",contract:"CG-SIGNING-SVC/1",kms:false,hsm:false,nonExportableApi:true});
    if (req.method==="POST" && url.pathname==="/v1/sign") {
      const body = JSON.parse(await readBody(req) || "{}");
      const { keyId, payloadDigest, algorithm } = body;
      if(!keyId || !payloadDigest) return json(res,400,{ok:false,error:"keyId and payloadDigest required"});
      if(algorithm && algorithm !== "ed25519") return json(res,400,{ok:false,error:"unsupported algorithm"});
      const ks = loadKeystore(storePath);
      const resolved = resolvePublicKey(ks,{ keyId });
      if(!resolved.ok) return json(res,409,{ok:false,error:resolved.code});
      const privPem = decryptPrivateKey(ks,{ keyId, passphrase });
      const priv = createPrivateKey(privPem);
      const signature = cryptoSign(null, Buffer.from(String(payloadDigest),"utf8"), priv).toString("base64");
      // NEVER return private key material
      return json(res,200,{ok:true,contract:"CG-SIGNING-SVC/1",keyId,algorithm:"ed25519",payloadDigest,signature,publicKeyPem:resolved.key.public_key_pem});
    }
    if (req.method==="GET" && url.pathname==="/v1/keys") {
      const ks = loadKeystore(storePath);
      const keys = (ks.keys||[]).map(k=>({key_id:k.key_id,status:k.status,algorithm:k.algorithm,has_private:!!k.encrypted_private}));
      return json(res,200,{ok:true,keys});
    }
    return json(res,404,{ok:false,error:"not_found"});
  } catch(e) {
    return json(res,500,{ok:false,error:"internal",message:e.message});
  }
});

server.listen(port, host, ()=>{ console.log(JSON.stringify({ok:true,service:"signing-service",host,port,store:storePath})); });
process.on("SIGINT", ()=>server.close(()=>process.exit(0)));
process.on("SIGTERM", ()=>server.close(()=>process.exit(0)));
