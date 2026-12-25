/**
 * Immutability guard for the anchored v1 golden receipt and its evidence.
 *
 * The receipt 0xd4ddd022… is anchored on Core Mainnet (EvidenceRegistry V1,
 * November 2026) and pinned in docs/rc-manifest-2026-09-19.json. Re-pinning
 * into state-pinning v2 is additive: those bytes and anchor records must never
 * change — a v2 receipt is a NEW commitment, not a rewrite of the old one.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ANCHORED_RECEIPT_ID = "0xd4ddd02204f55662ef7db62b7a720c7e8dbff8d92a1cc621df22cf1b5dc22627";

const FROZEN = {
  "examples/transfer/receipt-valid.json": "dae650255187eb6b20962266a6afaa81801a5c521aea176db68f04266a282669",
  "examples/transfer/receipt-invalid.json": "99c5e6d8f452852a62788aca0abab6a84a3682822644b38eabf587c897ab650b",
  "examples/transfer/verify-bundle.json": "f1e169ca91130bab8c12b3e6357fccba6bbd24bd4cb2f833f35c034fe3e755f6",
  "scripts/anchor-proof.json": "2890357541ae4cc242e635b1e32c9afd056f55b58a6cdcfd2008beeba92b94c4",
  "scripts/live-anchor-planned.json": "6425b77ba72f20b06abd6fcec4769b61aa18d3869a8f77a0900f8e18e35ec85a",
  "evidence/gate-3.6-november-mainnet-anchor-2026-11-17.json": "de9a17a08301c24bad146f2646ec049fd3c2e2d0d13ccd6b63900f1ce4bd6961",
  "docs/rc-manifest-2026-09-19.json": "1bd82476a40c70846019a7368aa10ee20d5f58c12ff50bc1656c864eeb163314",
};

test("the anchored v1 golden receipt, its evidence and anchor records are byte-frozen", () => {
  for (const [rel, expected] of Object.entries(FROZEN)) {
    const actual = createHash("sha256").update(readFileSync(join(REPO, rel))).digest("hex");
    assert.equal(actual, expected, `${rel} changed — it belongs to the anchored v1 receipt ${ANCHORED_RECEIPT_ID}`);
  }

  const proof = JSON.parse(readFileSync(join(REPO, "scripts/anchor-proof.json"), "utf8"));
  assert.equal(proof.receiptId, ANCHORED_RECEIPT_ID);
  const planned = JSON.parse(readFileSync(join(REPO, "scripts/live-anchor-planned.json"), "utf8"));
  assert.equal(planned.receiptId, ANCHORED_RECEIPT_ID);

  const gate = readFileSync(join(REPO, "evidence/gate-3.6-november-mainnet-anchor-2026-11-17.json"), "utf8");
  assert.ok(gate.includes(ANCHORED_RECEIPT_ID), "November anchor evidence must keep naming the anchored receiptId");

  const manifest = JSON.parse(readFileSync(join(REPO, "docs/rc-manifest-2026-09-19.json"), "utf8"));
  const files = manifest.files ?? manifest.rcFiles ?? manifest.entries ?? [];
  const entry = Array.isArray(files)
    ? files.find((f) => f && f.file === "examples/transfer/receipt-valid.json")
    : null;
  if (entry) {
    assert.equal(entry.sha256, FROZEN["examples/transfer/receipt-valid.json"]);
  } else {
    assert.ok(JSON.stringify(manifest).includes(FROZEN["examples/transfer/receipt-valid.json"]));
  }
});
