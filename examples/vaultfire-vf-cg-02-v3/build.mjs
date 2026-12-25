import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
function sha256(p){ return 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
const files=['README.md','wire-format-v3.schema.json','authority-status-active.json','authority-status-revoked.json','bundle.json','verify.mjs','build.mjs','verify.py'];
// only include files that exist (verify.py optional)
const present = files.filter(f => fs.existsSync(path.join(HERE,f)));
const manifest={
  schema:'coreguard.vf-cg-02.v3.manifest/1',
  fixture:'VF-CG-02-v3',
  synthetic:true,
  note:'SHA-256 over raw published file bytes as stored (no reformatting). The immutable public commit is the git commit that adds these files. The verifier checks these hashes at runtime before using any authority record.',
  files: Object.fromEntries(present.map(f=>[f, sha256(path.join(HERE,f))]))
};
fs.writeFileSync(path.join(HERE,'manifest.json'), JSON.stringify(manifest,null,2)+'\n');
console.log('wrote manifest with', present.length, 'files');
