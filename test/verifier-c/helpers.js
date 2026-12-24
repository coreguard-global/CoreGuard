import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { loadVerifierC, PACKAGE_ROOT } from "../../packages/verifier-c/index.js";

import { loadIndependentVerifier } from "../../packages/independent-verifier/index.js";

import { canonicalize as refCanonicalize } from "../../packages/canonical/index.js";
import { verifyBinding } from "../../packages/sdk/index.js";
import {
  EVM,
  CONTRACT_ADDR,
  makeAddress,
  eoaArgs,
  contractArgs,
  statePinnedProviders,
  callerContextProviders,
  flipRef,
} from "../sdk/helpers.js";
import {
  makeIntent,
  makeDeclaration,
  signDeclaration,
  seedKey,
} from "../firewall/helpers.js";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";

export const ivInstance = await loadIndependentVerifier();

/**
 * Verifier C needs Python ^3.14 (Dec-C-9). CI installs it via setup-python and
 * must fail closed if it is missing; a local box with 3.13 should not turn the
 * whole suite red with a misleading "version pin violation" load error. The
 * bridge is still loaded eagerly (a real failure — checksum mismatch, missing
 * interpreter, bridge crash — throws in every environment); only the specific
 * version-pin refusal becomes a named skip outside CI.
 */
export const PYTHON_PIN = "^3.14";

function probePythonVersion() {
  const candidates = process.env.PYTHON
    ? [process.env.PYTHON]
    : process.platform === "win32" ? ["python", "python3", "py"] : [PYTHON3, "python"];
  for (const bin of candidates) {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 10_000 });
    if (!r.error && r.status === 0) return `${(r.stdout || r.stderr || "").trim()} (${bin})`;
  }
  return null;
}

let cInstance = null;
let loadError = null;
try {
  cInstance = await loadVerifierC();
} catch (e) {
  loadError = e;
}

export const cSkipReason = (() => {
  if (!loadError) return null;
  const msg = String(loadError.message || loadError);
  if (/python version pin violation/i.test(msg) && !process.env.CI && process.env.CG_REQUIRE_VERIFIER_C !== "1") {
    return `requires Python ${PYTHON_PIN}; local interpreter is ${probePythonVersion() || "not found"} — CI pins 3.14 and enforces this fail-closed`;
  }
  throw loadError;
})();

/** `test` for CI and any host that can load the bridge; a named skip otherwise. */
export const testC = cSkipReason
  ? (name, fn) => test.skip(`${name} — ${cSkipReason}`, fn)
  : test;

export { cInstance };
export const normalize = (o) => JSON.parse(JSON.stringify(o));

export const verifyRef = async (input) => normalize(await verifyBinding(input));
export const verifyWasm = async (input) => normalize(await ivInstance.run(input));
export const verifyC = async (input) => normalize(await cInstance.run(input));

/** Assert deep equality across the FULL three-way triple (A, B, C). */
export function assertEnvelopeEqual3(ref, wasm, c, label = "") {
  const render = (o) => JSON.stringify(o, null, 2);
  try {
    assert.deepStrictEqual(ref, wasm);
    assert.deepStrictEqual(wasm, c);
  } catch (e) {
    const msg = label ? `[${label}] ` : "";
    throw new Error(
      `${msg}Three-way envelope mismatch:\nREF: ${render(ref)}\nB:   ${render(wasm)}\nC:   ${render(c)}\n${e.message}`
    );
  }
}

export { EVM, CONTRACT_ADDR, makeAddress, makeIntent, makeDeclaration, signDeclaration, seedKey, eoaArgs, contractArgs, statePinnedProviders, callerContextProviders, flipRef };

export { PACKAGE_ROOT };