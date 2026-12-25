import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const sha256=(b)=>crypto.createHash('sha256').update(b).digest('hex');
const files=['README.md','wire-format-v3.schema.json','authority-active.json','authority-revoked.json','authority-stale.json','authority-wrong-source.json','authority-bad-seq.json','bundle.json','verify.mjs','verify.py','build.mjs'];
const manifest={ suiteId:'VF-CG-03', schema:'vaultfire.vf-cg-03.manifest/1', canonicalization:{ fileHash:'SHA-256 over raw bytes' }, files:{} };
for(const f of files){ manifest.files[f]='sha256:'+sha256(fs.readFileSync(path.join(dir,f))); }
fs.writeFileSync(path.join(dir,'manifest.json'), JSON.stringify(manifest,null,2)+'\n');
console.log('wrote manifest with', files.length, 'files');
