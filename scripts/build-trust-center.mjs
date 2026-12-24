#!/usr/bin/env node
/**
 * build-trust-center.mjs — the presentation layer, generated from committed
 * artifacts only.
 *
 * Usage: node scripts/build-trust-center.mjs [--write|--check]
 * Exit: 0 clean/written, 1 stale (check), 2 usage/read error.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO = join(HERE, "..");

export const ARTIFACTS = {
  snapshot: "docs/state-snapshot.json",
  claims: "docs/claims-registry.json",
  badges: "docs/badge-registry.json",
  gate: "docs/release-gate.json",
  conformance: "docs/conformance-report.json",
  integrations: "docs/integration-registry.json",
  risks: "docs/risk-findings.json",
  reputation: "docs/reputation-registry.json",
};

export function readArtifacts(repo = DEFAULT_REPO) {
  const out = {};
  for (const [k, rel] of Object.entries(ARTIFACTS)) {
    const p = join(repo, rel);
    if (!existsSync(p)) throw new Error(`missing artifact: ${rel}`);
    try { out[k] = JSON.parse(readFileSync(p, "utf8")); }
    catch (e) { throw new Error(`${rel} is not valid JSON: ${e.message}`); }
  }
  return out;
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const nf = (n) => Number(n ?? 0).toLocaleString("en-US");
const shortCommit = (s) => String(s || "").slice(0, 8);

function badgeSvg(label, value, color) {
  const w1 = Math.max(52, label.length * 7 + 12);
  const w2 = Math.max(64, value.length * 7 + 12);
  const w = w1 + w2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}">
  <title>${esc(label)}: ${esc(value)}</title>
  <linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
  <rect width="${w}" height="20" rx="3" fill="#555"/>
  <rect x="${w1}" width="${w2}" height="20" rx="3" fill="${color}"/>
  <rect width="${w}" height="20" rx="3" fill="url(#s)"/>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${w1 / 2}" y="14">${esc(label)}</text>
    <text x="${w1 + w2 / 2}" y="14">${esc(value)}</text>
  </g>
</svg>
`;
}

function page(lang, a) {
  const ar = lang === "ar";
  const s = a.snapshot, c = a.claims, b = a.badges, g = a.gate, cf = a.conformance, i = a.integrations, r = a.risks, rep = a.reputation;
  const files = s.boundaryAudit?.filesScanned ?? 0;
  const violations = s.boundaryAudit?.violations ?? 0;
  const d = s.docsNode ?? {};
  const total = c.counts?.total ?? c.claims?.length ?? 0;
  const verified = c.counts?.verified ?? c.counts?.byStatus?.VERIFIED ?? 0;
  const adapters = i.adapters ?? [];
  const findings = r.findings ?? [];
  const external = Object.values(rep.counters ?? {}).reduce((x, y) => x + Number(y || 0), 0);
  const T = ar ? {
    title: "مركز الثقة — CoreGuard",
    sub: "كل رقم في هذه الصفحة مقيس من مستودع مُلتزَم، وكل ادعاء مصنّف بصدق — لا شعارات.",
    measured: "قياس", commit: "الالتزام", snapshot: "لقطة الحالة",
    kpis: [
      ["الاختبارات", nf(s.testsTotal), "مجموع النجاح المثبّت في اللقطة"],
      ["تدقيق الحدود", `${nf(files)} ملفًا`, `${nf(violations)} مخالفة`],
      ["عقد الوثائق", `${d.executed} / ${d.skipListed} / ${d.docsCovered}`, "مُنفّذ / مستثنى بسبب / وثائق مغطّاة"],
      ["الادعاءات", `${verified} / ${total}`, "مُتحقَّق منها مقابل الإجمالي"],
      ["الشارات الصادرة", nf(b.issuerCount ?? 0), `${nf(b.specimenCount ?? 0)} نموذج تصميم`],
      ["بوابة الإصدار", g.verdict, `${g.passed}/${g.total} ساقًا`],
      ["المطابقة", cf.defaultVerdict, `${cf.criteria?.length ?? 0} معيارًا · CG-CR/1`],
    ],
    notTitle: "ما لا تدّعيه هذه الصفحة",
    not: [
      "لا إيرادات، ولا عملاء، ولا شراكات، ولا تبنّي من طرف ثالث.",
      "لا مراجعة بشرية خارجية، ولا مراجعة قانونية، ولا تدقيق من طرف ثالث.",
      "لا توقيع ولا بث على Mainnet، ولا تفويض لأي معاملة.",
      "لا شهادة أمان أو امتثال؛ الشارات الصادرة صفر، والسمعة غير مُثبتة.",
      "القياسات تصف الشجرة المُلتزَمة، لا وعودًا مستقبلية.",
      "VERIFIED ≠ SAFE — التحقق يعني مطابقة البايتات والشروط المعلنة، لا الأمان أو الامتثال.",
    ],
    claimsTitle: "سجل الادعاءات", claimHead: ["المعرّف", "الادعاء", "الحالة", "المستوى", "الدليل"],
    matrixTitle: "مصفوفة التكامل", matrixHead: ["المحول", "الحالة", "التكامل", "الشبكة"],
    riskTitle: "نتائج المخاطر", riskHead: ["المعرّف", "العنوان", "الخطورة", "الحالة"],
    repTitle: "السمعة", repLine: `الدرجة: ${rep.grade} — النقاط: ${nf(rep.score)} — عدّادات خارجية: ${nf(external)}`,
    evidenceTitle: "فهرس الأدلة",
    evidence: [["لقطة الحالة", ARTIFACTS.snapshot], ["سجل الادعاءات", ARTIFACTS.claims], ["سجل الشارات", ARTIFACTS.badges], ["بوابة الإصدار", ARTIFACTS.gate], ["تقرير المطابقة", ARTIFACTS.conformance], ["سجل التكامل", ARTIFACTS.integrations], ["نتائج المخاطر", ARTIFACTS.risks], ["سجل السمعة", ARTIFACTS.reputation]],
    footer: "أُنشئت هذه الصفحة آليًا من الملفات المُلتزَمة. لا تحليلات، ولا طلبات شبكة، ولا أرقام مكتوبة يدويًا.",
    statusNote: "الحالات: VERIFIED · UNKNOWN · HYPOTHESIS · RESEARCH · GATED · NOT_PERFORMED — ولا واحدة منها تعني أمانًا أو امتثالًا.",
  } : {
    title: "CoreGuard Trust Center",
    sub: "Every number on this page is measured from a committed artifact, and every claim is classified honestly — no slogans.",
    measured: "Measured", commit: "Commit", snapshot: "State snapshot",
    kpis: [
      ["Tests", nf(s.testsTotal), "machine-pinned pass total"],
      ["Boundary audit", `${nf(files)} files`, `${nf(violations)} violations`],
      ["Docs contract", `${d.executed} / ${d.skipListed} / ${d.docsCovered}`, "executed / skip-listed / docs covered"],
      ["Claims", `${verified} / ${total}`, "verified of total"],
      ["Badges issued", nf(b.issuerCount ?? 0), `${nf(b.specimenCount ?? 0)} design specimens`],
      ["Release gate", g.verdict, `${g.passed}/${g.total} legs`],
      ["Conformance", cf.defaultVerdict, `${cf.criteria?.length ?? 0} criteria · CG-CR/1`],
    ],
    notTitle: "What this page does not claim",
    not: [
      "No revenue, customers, partnerships, or third-party adoption.",
      "No external human review, legal review, or third-party audit.",
      "No Mainnet signing or broadcast, and no authorization for any transaction.",
      "No security or compliance certification; badges issued are zero and reputation is UNPROVEN.",
      "The measurements describe the committed tree, not future promises.",
      "VERIFIED ≠ SAFE — verification means the bytes and declared conditions matched, not safety or compliance.",
    ],
    claimsTitle: "Claims registry", claimHead: ["ID", "Claim", "Status", "Level", "Evidence"],
    matrixTitle: "Integration matrix", matrixHead: ["Adapter", "Status", "Integration", "Network"],
    riskTitle: "Risk findings", riskHead: ["ID", "Title", "Severity", "Status"],
    repTitle: "Reputation", repLine: `Grade: ${rep.grade} — score: ${nf(rep.score)} — external counters: ${nf(external)}`,
    evidenceTitle: "Evidence index",
    evidence: [["State snapshot", ARTIFACTS.snapshot], ["Claims registry", ARTIFACTS.claims], ["Badge registry", ARTIFACTS.badges], ["Release gate", ARTIFACTS.gate], ["Conformance report", ARTIFACTS.conformance], ["Integration registry", ARTIFACTS.integrations], ["Risk findings", ARTIFACTS.risks], ["Reputation registry", ARTIFACTS.reputation]],
    footer: "Generated from committed artifacts. No analytics, no network requests, no hand-written numbers.",
    statusNote: "Statuses: VERIFIED · UNKNOWN · HYPOTHESIS · RESEARCH · GATED · NOT_PERFORMED — none of them means safe or compliant.",
  };
  const kpis = T.kpis.map(([k, v, n]) => `<div class="kpi"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="n">${esc(n)}</div></div>`).join("\n");
  const not = T.not.map((x) => `<li>${esc(x)}</li>`).join("\n");
  const claims = (c.claims ?? []).map((x) => `<tr><td class="mono">${esc(x.id)}</td><td>${esc(x.claim)}</td><td><span class="pill ${esc(x.status)}">${esc(x.status)}</span></td><td>${esc(x.verificationLevel ?? "")}</td><td class="mono">${esc((x.evidence ?? [])[0] ?? "")}</td></tr>`).join("\n");
  const rows = adapters.map((x) => `<tr><td>${esc(x.name || x.id)}</td><td>${esc(x.status)}</td><td>${esc(x.integrationStatus)}</td><td>${esc(x.networkCall)}</td></tr>`).join("\n");
  const risks = findings.map((x) => `<tr><td class="mono">${esc(x.id)}</td><td>${esc(x.title)}</td><td>${esc(x.severity)}</td><td><span class="pill ${esc(x.status)}">${esc(x.status)}</span></td></tr>`).join("\n");
  const evidence = T.evidence.map(([l, h]) => `<li><a href="${esc(h)}">${esc(l)}</a> <span class="mono">${esc(h)}</span></li>`).join("\n");
  return `<!doctype html>
<html lang="${ar ? "ar" : "en"}" dir="${ar ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(T.title)}</title>
<meta name="description" content="${esc(T.sub)}">
<style>
:root{--bg:#0b1020;--card:#121a33;--ink:#e8eefc;--muted:#9fb0d0;--line:#243154;--good:#2ea043;--warn:#d29922;--bad:#da3633;--info:#0969da;--accent:#7c5cff}
*{box-sizing:border-box}
body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#1a2550 0%,var(--bg) 60%);color:var(--ink);font:16px/1.7 "Segoe UI",Tahoma,"Noto Naskh Arabic","Noto Sans Arabic",system-ui,sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:40px 20px 64px}
header{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-end;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:20px}
h1{font-size:clamp(28px,4vw,44px);margin:0;letter-spacing:-.02em}
.sub{color:var(--muted);max-width:70ch;margin:8px 0 0}
.meta{font-size:13px;color:var(--muted);text-align:${ar ? "left" : "right"}}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:26px 0}
.kpi{background:linear-gradient(180deg,var(--card),#0e1730);border:1px solid var(--line);border-radius:14px;padding:16px}
.kpi .k{color:var(--muted);font-size:13px}.kpi .v{font-size:26px;font-weight:700;margin:4px 0}.kpi .n{color:var(--muted);font-size:12px}
section{margin:34px 0}
h2{font-size:22px;margin:0 0 12px;border-${ar ? "right" : "left"}:4px solid var(--accent);padding-${ar ? "right" : "left"}:12px}
.not{background:#1a1220;border:1px solid #4a2440;border-radius:14px;padding:18px 22px}
.not ul{margin:0;padding-${ar ? "right" : "left"}:20px}.not li{margin:6px 0}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
th,td{padding:10px 12px;border-bottom:1px solid var(--line);text-align:${ar ? "right" : "left"};vertical-align:top;font-size:14px}
th{background:#16213f;color:var(--muted);font-weight:600}tr:last-child td{border-bottom:0}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:var(--muted)}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;border:1px solid currentColor}
.VERIFIED,.OK{color:var(--good)}.UNKNOWN,.GATED,.UNVERIFIED{color:var(--warn)}.NOT_PERFORMED,.OPEN{color:var(--bad)}.RESEARCH,.HYPOTHESIS{color:var(--info)}
.rep{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:18px}.rep .big{font-size:28px;font-weight:800}.rep .rule{color:var(--muted);font-size:14px}
.ev{columns:2;gap:24px}.ev li{margin:6px 0;break-inside:avoid}a{color:#8ab4ff}
footer{margin-top:44px;border-top:1px solid var(--line);padding-top:16px;color:var(--muted);font-size:13px}
@media(max-width:720px){.ev{columns:1}}
@media print{body{background:#fff;color:#111}.kpi,table,.rep,.not{background:#fff;border-color:#ccc}.mono,a{color:#333}}
</style>
</head>
<body><div class="wrap">
<header><div><h1>${esc(T.title)}</h1><p class="sub">${esc(T.sub)}</p></div>
<div class="meta"><div>${esc(T.measured)}: <span class="mono">${esc(s.measuredAtUtc ?? "")}</span></div><div>${esc(T.commit)}: <span class="mono">${esc(shortCommit(s.gitCommit))}</span></div><div><a href="${ARTIFACTS.snapshot}">${esc(T.snapshot)}</a></div><div><a href="${ar ? "TRUST-CENTER-en.html" : "TRUST-CENTER.html"}">${ar ? "English" : "Arabic"}</a></div></div></header>
<div class="grid">${kpis}</div>
<section class="not"><h2>${esc(T.notTitle)}</h2><ul>${not}</ul></section>
<section><h2>${esc(T.claimsTitle)}</h2><table><thead><tr>${T.claimHead.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${claims}</tbody></table><p class="mono">${esc(T.statusNote)}</p></section>
<section><h2>${esc(T.matrixTitle)}</h2><table><thead><tr>${T.matrixHead.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></section>
<section><h2>${esc(T.riskTitle)}</h2><table><thead><tr>${T.riskHead.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${risks}</tbody></table></section>
<section><h2>${esc(T.repTitle)}</h2><div class="rep"><div class="big">${esc(rep.grade)}</div><div>${esc(T.repLine)}</div><p class="rule">${esc(rep.rule)}</p></div></section>
<section><h2>${esc(T.evidenceTitle)}</h2><ul class="ev">${evidence}</ul></section>
<footer>${esc(T.footer)}</footer>
</div></body></html>
`;
}

function integrationMatrix(lang, a) {
  const ar = lang === "ar";
  const i = a.integrations;
  const p = i.platform ?? {};
  const rows = (i.adapters ?? []).map((x) => `| \`${x.id}\` | ${x.status} | ${x.integrationStatus} | ${x.networkCall} |`).join("\n");
  if (ar) {
    return `# مصفوفة التكامل — CoreGuard

> مُولَّدة من \`docs/integration-registry.json\`. الحالات \`NOT_BUILT\` و\`NOT_PERFORMED\` هي الافتراض الصادق حتى يوجد مُتكامل مُسمّى وموافقة مالك لكل خطوة.

| المحول | الحالة | التكامل | الشبكة |
|---|---|---|---|
${rows}

- مستوى المنصة: **${p.platformLevel ?? ""}** — ${p.platformLevelLabel ?? ""}
- مجموعة المطابقة: **${p.conformanceSuite ?? ""}**
- الاختبارات: **${p.testsTotal ?? ""}** · ملفات الحدود: **${p.filesScanned ?? ""}** · المخالفات: **${p.violations ?? 0}**
- عقد الوثائق: **${p.docsNode?.executed ?? ""} / ${p.docsNode?.skipListed ?? ""} / ${p.docsNode?.docsCovered ?? ""}**
`;
  }
  return `# CoreGuard Integration Matrix

> Generated from \`docs/integration-registry.json\`. \`NOT_BUILT\` and \`NOT_PERFORMED\` are the honest default until a named integrator exists and the owner approves each step.

| Adapter | Status | Integration | Network |
|---|---|---|---|
${rows}

- Platform level: **${p.platformLevel ?? ""}** — ${p.platformLevelLabel ?? ""}
- Conformance suite: **${p.conformanceSuite ?? ""}**
- Tests: **${p.testsTotal ?? ""}** · boundary files: **${p.filesScanned ?? ""}** · violations: **${p.violations ?? 0}**
- Docs contract: **${p.docsNode?.executed ?? ""} / ${p.docsNode?.skipListed ?? ""} / ${p.docsNode?.docsCovered ?? ""}**
`;
}

function investorOnePager(lang, a) {
  const ar = lang === "ar";
  const s = a.snapshot, c = a.claims, g = a.gate, rep = a.reputation;
  if (ar) {
    return `# CoreGuard — صفحة واحدة للمستثمر

## ما هو

طبقة حقيقة قابلة للتحقق للتنفيذ: نيّة → سياسة → تنفيذ → إيصال يُعاد اشتقاقه بايتًا ببايت. كل ادعاء مصنّف، وكل رقم مقيس من شجرة مُلتزَمة.

## الحالة المقيسة (${s.measuredAtUtc ?? ""})

- **${s.testsTotal ?? ""}** اختبارًا ناجحًا، مثبّتة في \`docs/state-snapshot.json\`.
- **${s.boundaryAudit?.filesScanned ?? ""}** ملفًا في تدقيق الحدود، **${s.boundaryAudit?.violations ?? 0}** مخالفة.
- عقد الوثائق: **${s.docsNode?.executed ?? ""} / ${s.docsNode?.skipListed ?? ""} / ${s.docsNode?.docsCovered ?? ""}**.
- بوابة الإصدار: **${g.verdict}** (${g.passed}/${g.total} ساقًا).
- الادعاءات: **${c.counts?.verified ?? 0}/${c.counts?.total ?? 0}** مُتحقَّق منها؛ والباقي UNKNOWN/RESEARCH/GATED/NOT_PERFORMED بصدق.

## لماذا يهم

- **قابلية إعادة الاشتقاق** بدل الثقة في واجهة: الإيصال يُعاد بناؤه من البايتات، وأي تغيير يفشل مغلقًا.
- **هوية من الشبكة لا من الترويسة**: لا يمكن تزوير X-Forwarded-For لتجاوز قائمة السماح.
- **حدود معلنة**: لا توقيع ولا بث Mainnet من الوكيل؛ القرار قرار المالك.

## ما لا ندّعيه

- لا إيرادات، ولا عملاء، ولا شراكات، ولا تبنّي من طرف ثالث.
- لا مراجعة بشرية خارجية، ولا مراجعة قانونية، ولا تدقيق من طرف ثالث.
- الشارات الصادرة: **${a.badges.issuerCount ?? 0}**؛ السمعة: **${rep.grade}** بنقاط **${rep.score ?? 0}**.
- \`VERIFIED ≠ SAFE\` — التحقق يعني مطابقة البايتات والشروط المعلنة، لا الأمان أو الامتثال.

## أين تبدو الأدلة

\`docs/TRUST-CENTER.html\` · \`docs/state-snapshot.json\` · \`docs/claims-registry.json\` · \`docs/release-gate.json\` · \`docs/conformance-report.json\`
`;
  }
  return `# CoreGuard — Investor One-Pager

## What it is

A verifiable execution-truth layer: intent → policy → execution → a receipt that is re-derived byte-for-byte. Every claim is classified, and every number is measured from a committed tree.

## Measured state (${s.measuredAtUtc ?? ""})

- **${s.testsTotal ?? ""}** passing tests, pinned in \`docs/state-snapshot.json\`.
- **${s.boundaryAudit?.filesScanned ?? ""}** files in the boundary audit, **${s.boundaryAudit?.violations ?? 0}** violations.
- Docs contract: **${s.docsNode?.executed ?? ""} / ${s.docsNode?.skipListed ?? ""} / ${s.docsNode?.docsCovered ?? ""}**.
- Release gate: **${g.verdict}** (${g.passed}/${g.total} legs).
- Claims: **${c.counts?.verified ?? 0}/${c.counts?.total ?? 0}** verified; the rest are honestly UNKNOWN/RESEARCH/GATED/NOT_PERFORMED.

## Why it matters

- **Re-derivation over trust**: the receipt is rebuilt from bytes, and any change fails closed.
- **Identity from the wire, not a header**: a forged X-Forwarded-For cannot bypass the allowlist.
- **Declared boundaries**: the agent never signs or broadcasts on Mainnet; that decision is the owner's.

## What we do not claim

- No revenue, customers, partnerships, or third-party adoption.
- No external human review, legal review, or third-party audit.
- Badges issued: **${a.badges.issuerCount ?? 0}**; reputation: **${rep.grade}** at **${rep.score ?? 0}** points.
- \`VERIFIED ≠ SAFE\` — verification means the bytes and declared conditions matched, not safety or compliance.

## Where the evidence lives

\`docs/TRUST-CENTER-en.html\` · \`docs/state-snapshot.json\` · \`docs/claims-registry.json\` · \`docs/release-gate.json\` · \`docs/conformance-report.json\`
`;
}

function contributorFunnel(lang, a) {
  const ar = lang === "ar";
  const s = a.snapshot;
  if (ar) {
    return `# مسار المساهم — CoreGuard

> مُولَّد من \`docs/state-snapshot.json\` و\`package.json\`. الأوامر في كتل \`text\` حتى لا يشغّلها عقد الوثائق نيابةً عنك.

## 1) تحقّق من بيئتك

\`\`\`text
npm run preflight
\`\`\`

## 2) شغّل الحزمة كاملة

\`\`\`text
npm ci
npm test
\`\`\`

المجموع المثبّت: **${s.testsTotal ?? ""}** اختبارًا. أي تغيير في العدد يجب أن يُعيد تثبيت اللقطة:
\`\`\`text
npm run state:repin
\`\`\`

## 3) اختر أول مهمة

- ابحث عن \`good first issue\` في المستودع.
- ابدأ بوثيقة أو اختبار صغير؛ لا حاجة لتعديل النواة.
- اقرأ \`AGENTS.md\` — فيه الدروس التشغيلية التي تمنع الأخطاء المتكررة.

## 4) قبل فتح PR

\`\`\`text
npm run prepush
npm run docs:numbers:check
npm run state:check
\`\`\`

- لا تكتب رقمًا يدويًا: شغّل \`npm run docs:numbers:write\`.
- لا تعدّل ملفًا مُولَّدًا يدويًا؛ أعد توليده.
- اتبع قالب الـ PR، واذكر الأمر الذي يقيس ادعاءك.

## 5) ما نرحّب به

- اختبارات سلبية (negative controls) لأي حارس جديد.
- ترجمة عربية/إنجليزية متطابقة الحقائق.
- تكاملات حقيقية مع مُتكامل مُسمّى — لا ادعاءات تبنّي.
`;
  }
  return `# CoreGuard Contributor Funnel

> Generated from \`docs/state-snapshot.json\` and \`package.json\`. Commands live in \`text\` fences so the docs contract does not run them on your behalf.

## 1) Check your environment

\`\`\`text
npm run preflight
\`\`\`

## 2) Run the suite

\`\`\`text
npm ci
npm test
\`\`\`

The pinned total is **${s.testsTotal ?? ""}** tests. Any count change must re-pin the snapshot:
\`\`\`text
npm run state:repin
\`\`\`

## 3) Pick a first task

- Look for \`good first issue\` in the repository.
- Start with a doc or a small test; the core does not need to change.
- Read \`AGENTS.md\` — it carries the operational lessons that prevent repeat mistakes.

## 4) Before opening a PR

\`\`\`text
npm run prepush
npm run docs:numbers:check
npm run state:check
\`\`\`

- Never hand-write a number: run \`npm run docs:numbers:write\`.
- Never hand-edit a generated file; regenerate it.
- Follow the PR template and name the command that measures your claim.

## 5) What we welcome

- Negative controls for every new guard.
- Arabic/English pairs that match fact-for-fact.
- Real integrations with a named integrator — no adoption claims.
`;
}

export function buildAll(repo = DEFAULT_REPO) {
  const a = readArtifacts(repo);
  const s = a.snapshot;
  const out = new Map();
  out.set("docs/TRUST-CENTER.html", page("ar", a));
  out.set("docs/TRUST-CENTER-en.html", page("en", a));
  out.set("docs/INTEGRATION-MATRIX.md", integrationMatrix("ar", a));
  out.set("docs/INTEGRATION-MATRIX-en.md", integrationMatrix("en", a));
  out.set("docs/INVESTOR-ONE-PAGER.md", investorOnePager("ar", a));
  out.set("docs/INVESTOR-ONE-PAGER-en.md", investorOnePager("en", a));
  out.set("docs/CONTRIBUTOR-FUNNEL.md", contributorFunnel("ar", a));
  out.set("docs/CONTRIBUTOR-FUNNEL-en.md", contributorFunnel("en", a));
  out.set("docs/assets/badges/state-tests.svg", badgeSvg("tests", `${s.testsTotal} passing`, "#2ea043"));
  out.set("docs/assets/badges/state-boundary.svg", badgeSvg("boundary", `${s.boundaryAudit?.filesScanned} files · ${s.boundaryAudit?.violations} violations`, "#0969da"));
  out.set("docs/assets/badges/state-docs.svg", badgeSvg("docs-node", `${s.docsNode?.executed} executed · ${s.docsNode?.skipListed} skipped`, "#7c5cff"));
  out.set("docs/assets/badges/manifest.json", JSON.stringify({
    schema: "CG-BADGES/1",
    generatedFrom: ARTIFACTS.snapshot,
    measuredAtUtc: s.measuredAtUtc,
    gitCommit: s.gitCommit,
    badges: [
      { id: "tests", file: "state-tests.svg", label: "tests", value: `${s.testsTotal} passing`, source: "docs/state-snapshot.json#testsTotal" },
      { id: "boundary", file: "state-boundary.svg", label: "boundary", value: `${s.boundaryAudit?.filesScanned} files · ${s.boundaryAudit?.violations} violations`, source: "docs/state-snapshot.json#boundaryAudit" },
      { id: "docs", file: "state-docs.svg", label: "docs-node", value: `${s.docsNode?.executed} executed · ${s.docsNode?.skipListed} skipped`, source: "docs/state-snapshot.json#docsNode" },
    ],
  }, null, 2) + "\n");
  return out;
}

export function checkAll(repo = DEFAULT_REPO, overrides = {}) {
  const built = buildAll(repo);
  const stale = [];
  for (const [rel, content] of built) {
    const actual = Object.prototype.hasOwnProperty.call(overrides, rel)
      ? overrides[rel]
      : (existsSync(join(repo, rel)) ? readFileSync(join(repo, rel), "utf8") : null);
    if (actual !== content) stale.push(rel);
  }
  return stale;
}

const mode = process.argv.slice(2)[0] ?? "--check";
const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  if (!["--write", "--check"].includes(mode)) {
    console.error("usage: node scripts/build-trust-center.mjs [--write|--check]");
    process.exit(2);
  }
  try {
    if (mode === "--check") {
      const stale = checkAll(DEFAULT_REPO);
      if (stale.length) {
        console.error(`TRUST-CENTER: STALE  ${stale.length} generated surface(s) — run \`npm run trust:build\``);
        for (const f of stale) console.error(`  ${f}`);
        process.exit(1);
      }
      console.log("TRUST-CENTER: OK  (all generated surfaces match their committed artifacts)");
      process.exit(0);
    }
    const built = buildAll(DEFAULT_REPO);
    for (const [rel, content] of built) {
      const p = join(DEFAULT_REPO, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content, "utf8");
    }
    console.log(`TRUST-CENTER: wrote ${built.size} generated surface(s)`);
    process.exit(0);
  } catch (e) {
    console.error(`TRUST-CENTER: ERROR ${e.message}`);
    process.exit(2);
  }
}
