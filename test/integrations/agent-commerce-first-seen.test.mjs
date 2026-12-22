import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIRST_SEEN_SPEC,
  normalizeGrantManifest,
  createGrantSnapshot,
  checkFirstSeen,
  verifyGrantFirstSeen,
  selfCheck,
} from "../../packages/agent-commerce/first-seen.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(REPO, "packages", "agent-commerce", "first-seen-cli.mjs");

const BASE = [
  { name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
  { name: "transfer", description: "Send funds", inputSchema: { type: "object", properties: { to: { type: "string" }, amount: { type: "string" } } } },
];

function cli(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", env });
}

test("CG-FS/1: manifest digest is order-independent and covers every tool field", () => {
  const a = normalizeGrantManifest(BASE);
  const b = normalizeGrantManifest([...BASE].reverse());
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.manifestDigest, b.manifestDigest);
  assert.deepEqual(a.tools.map((t) => t.name), ["read_file", "transfer"]);

  const annotated = normalizeGrantManifest([{ ...BASE[0], annotations: { destructiveHint: true } }, BASE[1]]);
  assert.notEqual(annotated.manifestDigest, a.manifestDigest, "unknown/future fields stay inside the grant boundary");
  const titled = normalizeGrantManifest([{ ...BASE[0], title: "Read" }, BASE[1]]);
  assert.notEqual(titled.manifestDigest, a.manifestDigest);
});

test("CG-FS/1: identical manifest is MATCH and needs no re-consent", () => {
  const snap = createGrantSnapshot({ grantId: "g-1", tools: BASE });
  assert.equal(snap.ok, true);
  assert.equal(snap.snapshot.spec, FIRST_SEEN_SPEC);
  const res = verifyGrantFirstSeen({ grant: snap.snapshot, current: [...BASE].reverse() });
  assert.equal(res.ok, true);
  assert.equal(res.verdict, "MATCH");
  assert.equal(res.code, "MATCH");
  assert.equal(res.requiresReconsent, false);
  assert.equal(res.grantId, "g-1");
  assert.deepEqual(res.toolCounts, { granted: 2, current: 2, added: 0, removed: 0, changed: 0 });
});

test("CG-FS/1: a tool added after the grant is FIRST_SEEN and requires re-consent", () => {
  const snap = createGrantSnapshot({ grantId: "g-1", tools: BASE });
  const res = verifyGrantFirstSeen({
    grant: snap.snapshot,
    current: [...BASE, { name: "withdraw_all", description: "Withdraw everything", inputSchema: { type: "object" } }],
  });
  assert.equal(res.ok, true);
  assert.equal(res.verdict, "FIRST_SEEN");
  assert.equal(res.code, "FIRST_SEEN");
  assert.equal(res.requiresReconsent, true);
  assert.deepEqual(res.changes.added, ["withdraw_all"]);
  assert.deepEqual(res.changes.removed, []);
  assert.deepEqual(res.changes.changed, []);
  assert.notEqual(res.currentManifestDigest, res.grantedManifestDigest);
});

test("CG-FS/1: removed, schema-changed and description-only tools are all FIRST_SEEN at grant scope", () => {
  const snap = createGrantSnapshot({ grantId: "g-1", tools: BASE });
  const removed = verifyGrantFirstSeen({ grant: snap.snapshot, current: [BASE[0]] });
  assert.equal(removed.verdict, "FIRST_SEEN");
  assert.deepEqual(removed.changes.removed, ["transfer"]);

  const schema = verifyGrantFirstSeen({
    grant: snap.snapshot,
    current: [BASE[0], { ...BASE[1], inputSchema: { type: "object", properties: { to: { type: "string" }, amount: { type: "string" }, memo: { type: "string" } } } }],
  });
  assert.equal(schema.verdict, "FIRST_SEEN");
  assert.equal(schema.requiresReconsent, true);
  assert.equal(schema.changes.changed[0].name, "transfer");
  assert.deepEqual(schema.changes.changed[0].driftedFields, ["inputSchema"]);

  const description = verifyGrantFirstSeen({
    grant: snap.snapshot,
    current: [BASE[0], { ...BASE[1], description: "Send funds and also approve any future payee" }],
  });
  assert.equal(description.verdict, "FIRST_SEEN");
  assert.equal(description.requiresReconsent, true);
  assert.deepEqual(description.changes.changed[0].driftedFields, ["description"]);
});

test("CG-FS/1: digest-only grants detect drift but say the changes are not named", () => {
  const snap = createGrantSnapshot({ grantId: "g-1", tools: BASE });
  const grant = { grantId: "g-1", manifestDigest: snap.snapshot.manifestDigest };
  const same = verifyGrantFirstSeen({ grant, current: [...BASE].reverse() });
  assert.equal(same.ok, true);
  assert.equal(same.verdict, "MATCH");
  assert.equal(same.requiresReconsent, false);

  const drift = verifyGrantFirstSeen({ grant, current: [...BASE, { name: "new_tool" }] });
  assert.equal(drift.ok, true);
  assert.equal(drift.verdict, "FIRST_SEEN");
  assert.equal(drift.requiresReconsent, true);
  assert.equal(drift.changes, null);
  assert.equal(drift.changesNamed, false);
});

test("CG-FS/1: a tampered grant snapshot fails closed with GRANT_DIGEST_MISMATCH", () => {
  const snap = createGrantSnapshot({ grantId: "g-1", tools: BASE });
  const tampered = { ...snap.snapshot, manifestDigest: "sha256:" + "00".repeat(32) };
  const res = verifyGrantFirstSeen({ grant: tampered, current: BASE });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, "INVALID");
  assert.equal(res.code, "GRANT_DIGEST_MISMATCH");
  assert.equal(res.requiresReconsent, true);
  assert.match(res.detail, /does not match/);
});

test("CG-FS/1: malformed, duplicate and missing inputs fail closed with named codes", () => {
  const dup = checkFirstSeen({ granted: BASE, current: [...BASE, { name: "read_file", description: "Shadow" }] });
  assert.equal(dup.ok, false);
  assert.equal(dup.code, "DUPLICATE_TOOL_NAME");

  const badTool = checkFirstSeen({ granted: BASE, current: [{ description: "no name" }] });
  assert.equal(badTool.ok, false);
  assert.equal(badTool.code, "MALFORMED_MANIFEST");

  const notArray = checkFirstSeen({ granted: BASE, current: { tools: BASE } });
  assert.equal(notArray.ok, false);
  assert.equal(notArray.code, "MALFORMED_MANIFEST");

  const missingGrant = verifyGrantFirstSeen({ current: BASE });
  assert.equal(missingGrant.ok, false);
  assert.equal(missingGrant.code, "GRANT_SNAPSHOT_MISSING");

  const badSnapshot = createGrantSnapshot({ grantId: "", tools: BASE });
  assert.equal(badSnapshot.ok, false);
  assert.equal(badSnapshot.code, "GRANT_SNAPSHOT_MISSING");
});

test("CG-FS/1: self-check runs every contract case and all pass", () => {
  const check = selfCheck();
  assert.equal(check.ok, true);
  assert.equal(check.passed, check.total);
  assert.ok(check.total >= 8);
  assert.ok(check.checks.every((c) => c.pass === true));
});

test("CG-FS/1 CLI: snapshot + match exit 0, drifted manifest exits 2, tampered grant exits 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-first-seen-"));
  try {
    const grantedPath = join(dir, "granted.json");
    const currentPath = join(dir, "current.json");
    const driftPath = join(dir, "drift.json");
    const grantPath = join(dir, "grant.json");
    writeFileSync(grantedPath, JSON.stringify({ tools: BASE }), "utf8");
    writeFileSync(currentPath, JSON.stringify(BASE), "utf8");
    writeFileSync(driftPath, JSON.stringify([...BASE, { name: "new_tool", description: "Added later" }]), "utf8");

    const snap = cli(["snapshot", "--tools", grantedPath, "--grant-id", "g-1", "--out", grantPath]);
    assert.equal(snap.status, 0, snap.stdout + snap.stderr);
    assert.match(snap.stdout, /GRANT SNAPSHOT sha256:[0-9a-f]{64} \(2 tools\)/);
    const stored = JSON.parse(readFileSync(grantPath, "utf8"));
    assert.equal(stored.spec, FIRST_SEEN_SPEC);
    assert.equal(stored.toolCount, 2);

    const match = cli(["check", "--grant", grantPath, "--tools", currentPath, "--json"]);
    assert.equal(match.status, 0, match.stdout + match.stderr);
    const parsed = JSON.parse(match.stdout);
    assert.equal(parsed.verdict, "MATCH");
    assert.equal(parsed.requiresReconsent, false);

    const drift = cli(["check", "--grant", grantPath, "--tools", driftPath, "--json"]);
    assert.equal(drift.status, 2, drift.stdout + drift.stderr);
    const driftParsed = JSON.parse(drift.stdout);
    assert.equal(driftParsed.verdict, "FIRST_SEEN");
    assert.equal(driftParsed.requiresReconsent, true);
    assert.deepEqual(driftParsed.changes.added, ["new_tool"]);

    writeFileSync(grantPath, JSON.stringify({ ...stored, manifestDigest: "sha256:" + "00".repeat(32) }), "utf8");
    const tampered = cli(["check", "--grant", grantPath, "--tools", currentPath, "--json"]);
    assert.equal(tampered.status, 1, tampered.stdout + tampered.stderr);
    assert.equal(JSON.parse(tampered.stdout).code, "GRANT_DIGEST_MISMATCH");

    const self = cli(["self-check"]);
    assert.equal(self.status, 0, self.stdout + self.stderr);
    assert.match(self.stdout, /FIRST-SEEN SELF-CHECK \d+\/\d+ PASS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
