#!/usr/bin/env node
/**
 * ci-map.mjs — a generated, human-readable map of the pipeline.
 *
 * Reads every committed workflow with the real YAML parser and renders an
 * Arabic-first (RTL) page plus an English mirror. The output is deterministic:
 * workflows are sorted by file name, no timestamps, no run data. `--check`
 * fails when the committed pages no longer match the workflows, so the map
 * cannot describe a pipeline that no longer exists.
 *
 * Usage: node scripts/ci-map.mjs --write | --check
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function triggers(on) {
  if (typeof on === "string") return [on];
  if (!on || typeof on !== "object") return ["?"];
  return Object.keys(on);
}

export function buildMap(root = ROOT) {
  const dir = join(root, ".github", "workflows");
  const files = readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml")).sort();
  const workflows = [];
  for (const file of files) {
    const doc = parse(readFileSync(join(dir, file), "utf8"));
    const jobs = [];
    for (const [id, job] of Object.entries(doc.jobs || {})) {
      const steps = Array.isArray(job.steps) ? job.steps : [];
      jobs.push({
        id,
        name: job.name || id,
        runsOn: job["runs-on"] || "?",
        timeout: job["timeout-minutes"] ?? null,
        steps: steps.length,
        guards: steps.filter((s) => /guard|preflight/i.test(s.name || "")).length,
        artifacts: steps.filter((s) => String(s.uses || "").startsWith("actions/upload-artifact")).length,
        summaries: steps.filter((s) => String(s.run || "").includes("GITHUB_STEP_SUMMARY")).length,
      });
    }
    workflows.push({
      file,
      name: doc.name || file,
      triggers: triggers(doc.on),
      permissions: doc.permissions ? Object.keys(doc.permissions).join(", ") : "none",
      concurrency: doc.concurrency ? (doc.concurrency["cancel-in-progress"] === true ? "cancel PR" : "no cancel") : "none",
      jobs,
    });
  }
  return { workflows };
}

function page(map, lang) {
  const ar = lang === "ar";
  const t = {
    title: ar ? "CoreGuard — خريطة خط الأنابيب" : "CoreGuard — Pipeline map",
    intro: ar
      ? "هذه الخريطة مولّدة من ملفات سير العمل الملتزمة. كل صف هو وظيفة حقيقية: المشغّل، المهلة، عدد الخطوات، الحراس، والقطع الأثرية."
      : "Generated from the committed workflow files. Every row is a real job: trigger, timeout, steps, guards and artifacts.",
    workflow: ar ? "سير العمل" : "Workflow",
    triggers: ar ? "المشغلات" : "Triggers",
    permissions: ar ? "الصلاحيات" : "Permissions",
    concurrency: ar ? "التزامن" : "Concurrency",
    job: ar ? "الوظيفة" : "Job",
    runner: ar ? "المنفّذ" : "Runner",
    timeout: ar ? "المهلة (دقيقة)" : "Timeout (min)",
    steps: ar ? "الخطوات" : "Steps",
    guards: ar ? "الحراس" : "Guards",
    artifacts: ar ? "القطع الأثرية" : "Artifacts",
    summaries: ar ? "ملخصات" : "Summaries",
    footer: ar
      ? "الخريطة تُفحص بـ npm run ci:map:check — أي انحراف بينها وبين ملفات سير العمل يفشل البناء."
      : "Checked by npm run ci:map:check — any drift from the workflows fails the build.",
  };
  const sections = map.workflows.map((w) => {
    const rows = w.jobs.map((j) => `<tr><td>${esc(j.name)}</td><td><code>${esc(j.runsOn)}</code></td><td>${j.timeout ?? "—"}</td><td>${j.steps}</td><td>${j.guards}</td><td>${j.artifacts}</td><td>${j.summaries}</td></tr>`).join("");
    return `<section><h2>${esc(w.name)} <small><code>${esc(w.file)}</code></small></h2>
<p><strong>${t.triggers}:</strong> ${w.triggers.map((x) => `<code>${esc(x)}</code>`).join(" · ")} · <strong>${t.permissions}:</strong> <code>${esc(w.permissions)}</code> · <strong>${t.concurrency}:</strong> ${esc(w.concurrency)}</p>
<table><thead><tr><th>${t.job}</th><th>${t.runner}</th><th>${t.timeout}</th><th>${t.steps}</th><th>${t.guards}</th><th>${t.artifacts}</th><th>${t.summaries}</th></tr></thead><tbody>${rows}</tbody></table></section>`;
  }).join("\n");
  return `<!doctype html>
<html lang="${ar ? "ar" : "en"}" dir="${ar ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${t.title}</title>
<style>
:root{--ink:#0d1b2a;--muted:#5b6b7c;--line:#dbe3ec;--accent:#0b6e4f;--bg:#f7fafc}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;line-height:1.6}
header{padding:3rem 1.5rem 2rem;background:linear-gradient(135deg,#0d1b2a,#123b5e);color:#fff}
header h1{margin:0 0 .5rem;font-size:clamp(1.6rem,4vw,2.6rem)}header p{margin:0;max-width:70ch;color:#cfe3f5}
main{max-width:1100px;margin:0 auto;padding:1.5rem}
section{background:#fff;border:1px solid var(--line);border-radius:14px;padding:1.1rem 1.2rem;margin:1rem 0;box-shadow:0 1px 2px rgba(13,27,42,.05)}
h2{margin:.2rem 0 .4rem;font-size:1.15rem}h2 small{font-weight:400;color:var(--muted)}
p{margin:.3rem 0 .8rem;color:var(--muted);font-size:.92rem}
table{width:100%;border-collapse:collapse;font-size:.9rem}th,td{padding:.45rem .5rem;border-bottom:1px solid var(--line);text-align:start}
th{color:var(--muted);font-weight:600;font-size:.8rem;text-transform:uppercase;letter-spacing:.04em}
code{background:#eef4f9;padding:.1rem .3rem;border-radius:5px;font-size:.85em}
footer{max-width:1100px;margin:0 auto;padding:1rem 1.5rem 3rem;color:var(--muted);font-size:.85rem}
</style></head>
<body><header><h1>${t.title}</h1><p>${t.intro}</p></header><main>${sections}</main><footer>${t.footer}</footer></body></html>
`;
}

const invoked = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const write = process.argv.includes("--write");
  const check = process.argv.includes("--check");
  if (!write && !check) { console.error("usage: node scripts/ci-map.mjs --write | --check"); process.exit(2); }
  const map = buildMap();
  const outputs = [
    [join(ROOT, "docs", "CI.html"), page(map, "ar")],
    [join(ROOT, "docs", "CI-en.html"), page(map, "en")],
  ];
  if (write) {
    for (const [p, text] of outputs) { writeFileSync(p, text, "utf8"); console.log(`CI-MAP: wrote ${p}`); }
  } else {
    let bad = 0;
    for (const [p, text] of outputs) {
      let actual = "";
      try { actual = readFileSync(p, "utf8"); } catch { actual = ""; }
      if (actual !== text) { console.error(`CI-MAP: ${p} is stale — run npm run ci:map:write`); bad++; }
    }
    if (bad) process.exit(1);
    console.log(`CI-MAP: OK (${map.workflows.length} workflows)`);
  }
}
