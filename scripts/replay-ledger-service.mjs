#!/usr/bin/env node
/**
 * replay-ledger-service.mjs
 * Minimal local HTTP replay-ledger service (single-node, SQLite WAL).
 * NOT multi-region consensus / NOT HA. For local/networked simulation & ops hardening.
 */
import http from "node:http";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { openSqliteStorage } from "../packages/agent-commerce/prod/sqlite-storage.mjs";
import { acceptVerifiedEvidenceAndConfirmLifecycle } from "../packages/agent-commerce/prod/v2-atomic-acceptance.mjs";
import { verifyEvidenceEnvelope } from "../packages/agent-commerce/prod/v2-evidence.mjs";

function arg(name){ const i=process.argv.indexOf(name); return i>=0 ? process.argv[i+1] : undefined; }
const port = Number(arg("--port") || process.env.PORT || 8787);
const dbPath = path.resolve(arg("--db") || ".data/replay-ledger.sqlite");
const host = arg("--host") || "127.0.0.1";
mkdirSync(path.dirname(dbPath), { recursive: true });
const db = openSqliteStorage(dbPath);

function json(res, code, obj){ const b=Buffer.from(JSON.stringify(obj)); res.writeHead(code,{"content-type":"application/json","content-length":b.length}); res.end(b); }
async function readBody(req){ const chunks=[]; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString("utf8"); }

const server = http.createServer(async (req,res)=>{
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    if (req.method==="GET" && url.pathname==="/health") return json(res,200,{ok:true,service:"replay-ledger",contract:"CG-REPLAY-LEDGER-SVC/1",ha:false,consensus:false});
    if (req.method==="POST" && url.pathname==="/v1/accept") {
      const body = JSON.parse(await readBody(req) || "{}");
      const { tenantId, outbox, attempt, operation, envelope, verificationContext, nowIso } = body;
      if(!tenantId || !outbox || !attempt || !operation || !envelope || !verificationContext) return json(res,400,{ok:false,error:"missing required fields (tenantId,outbox,attempt,operation,envelope,verificationContext)"});
      try { db.ensureTenant({ id: tenantId, name: tenantId }); } catch {}
      const verifiedEvidence = verifyEvidenceEnvelope(envelope, verificationContext);
      try {
        const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId, outbox, attempt, operation, verifiedEvidence, nowIso: nowIso || new Date().toISOString() });
        return json(res,200,{ok:true, verificationStatus: verifiedEvidence.status, ...r});
      } catch(e) {
        return json(res,200,{ok:false, verificationStatus: verifiedEvidence.status, code:e.code||null, message:e.message, details:e.details||null});
      }
    }
    return json(res,404,{ok:false,error:"not_found"});
  } catch(e) {
    return json(res,500,{ok:false,error:"internal",message:e.message});
  }
});

server.listen(port, host, ()=>{ console.log(JSON.stringify({ok:true,service:"replay-ledger",host,port,db:dbPath})); });

process.on("SIGINT", ()=>{ server.close(()=>{ db.close(); process.exit(0); }); });
process.on("SIGTERM", ()=>{ server.close(()=>{ db.close(); process.exit(0); }); });
