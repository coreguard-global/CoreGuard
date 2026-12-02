import test from "node:test";
import assert from "node:assert/strict";
import { checkPage } from "../../scripts/smoke-pages.mjs";

test("Pages smoke: a good page passes", () => {
  assert.deepEqual(checkPage({ url: "https://x/", status: 200, body: "<title>CoreGuard</title>", expectedTotal: 2470 }), []);
  const json = JSON.stringify({ testsTotal: 2470 });
  assert.deepEqual(checkPage({ url: "https://x/state-snapshot.json", status: 200, body: json, expectedTotal: 2470 }), []);
  assert.match(checkPage({ url: "https://x/state-snapshot.json", status: 200, body: "{}", expectedTotal: 2470 })[0], /testsTotal/);
  assert.match(checkPage({ url: "https://x/state-snapshot.json", status: 200, body: "{", expectedTotal: 2470 })[0], /invalid JSON/);
});

test("Pages smoke: negative controls — status, title, encoding, total and mirror link bite", () => {
  assert.match(checkPage({ url: "https://x/", status: 404, body: "<title>CoreGuard</title>" })[0], /HTTP 404/);
  assert.match(checkPage({ url: "https://x/", status: 200, body: "<title>Other</title>" })[0], /title/);
  assert.match(checkPage({ url: "https://x/", status: 200, body: "<title>CoreGuard</title> ???" })[0], /encoding/);
  assert.match(checkPage({ url: "https://x/NUMBERS.html", status: 200, body: "<title>CoreGuard</title> 1", expectedTotal: 2470 })[0], /total/);
  assert.match(checkPage({ url: "https://x/TRUST-CENTER.html", status: 200, body: "<title>CoreGuard</title>" })[0], /English mirror/);
});
