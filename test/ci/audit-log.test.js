import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOG = readFileSync(join(REPO, "docs", "AUDIT-LOG.md"), "utf8");

function mainTableRows() {
  const lines = LOG.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\|\s*ID\s*\|\s*Date \(UTC\)\s*\|/.test(line));
  assert.ok(start >= 0, "docs/AUDIT-LOG.md must carry the audit entries table");
  const rows = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("|")) break;
    if (/^\|[\s|:-]+\|$/.test(line)) continue;
    rows.push(
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim())
    );
  }
  return rows;
}

const ROWS = mainTableRows();
const IDS = ROWS.map((row) => row[0]);

test("audit log entries are sorted newest-first with unique, well-formed IDs and dates", () => {
  assert.ok(ROWS.length > 0, "docs/AUDIT-LOG.md must have at least one entry");
  for (const row of ROWS) {
    assert.equal(row.length, 7, `entry ${row[0]} must have 7 columns`);
    const [id, date] = row;
    const match = /^AL-(\d{4}-\d{2}-\d{2})-(\d{3})$/.exec(id);
    assert.ok(match, `invalid audit id: ${id}`);
    assert.match(date, /^\d{4}-\d{2}-\d{2}$/, `invalid date for ${id}: ${date}`);
    assert.equal(match[1], date, `id date and Date column differ for ${id}`);
  }
  assert.equal(new Set(IDS).size, IDS.length, "audit ids must be unique");
  assert.deepEqual(
    [...IDS].sort().reverse(),
    IDS,
    "audit log rows must be sorted newest-first by ID"
  );
});

test("every audit entry carries its fields and resolvable evidence references", () => {
  for (const row of ROWS) {
    const [id, , surface, finding, liveStatus, sourceAction, evidence] = row;
    for (const [name, value] of [
      ["surface", surface],
      ["finding", finding],
      ["live status", liveStatus],
      ["source/action", sourceAction],
      ["evidence", evidence],
    ]) {
      assert.ok(value.length > 0, `${id}: ${name} must not be empty`);
    }

    const links = [...evidence.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((m) => m[1]);
    const paths = [...evidence.matchAll(/`([^`]+)`/g)]
      .map((m) => m[1])
      .filter((token) => token.includes("/") && /\.[a-z0-9]+$/i.test(token));

    assert.ok(
      links.length > 0 || paths.length > 0,
      `${id}: evidence must name a file or document`
    );

    for (const target of links) {
      if (/^https?:\/\//.test(target) || target.startsWith("#")) continue;
      assert.ok(
        existsSync(join(REPO, "docs", target)),
        `${id}: evidence link target is missing: docs/${target}`
      );
    }
    for (const path of paths) {
      assert.ok(existsSync(join(REPO, path)), `${id}: evidence path is missing: ${path}`);
    }
  }
});

test("audit IDs mentioned in the document all exist in the main table", () => {
  const mentioned = [...LOG.matchAll(/AL-\d{4}-\d{2}-\d{2}-\d{3}/g)].map((m) => m[0]);
  for (const id of new Set(mentioned)) {
    assert.ok(IDS.includes(id), `mentioned audit id is missing from the table: ${id}`);
  }
  const sectionIds = [
    ...LOG.matchAll(/^##\s+(AL-\d{4}-\d{2}-\d{2}-\d{3})\s+—/gm),
  ].map((m) => m[1]);
  assert.equal(new Set(sectionIds).size, sectionIds.length, "detail section ids must be unique");
  for (const id of sectionIds) {
    assert.ok(IDS.includes(id), `detail section id is missing from the table: ${id}`);
  }
});
