/**
 * Products adapter layer for CoreGuard Verification Profile (`coreguard-verification/1`).
 *
 * Independent verification infrastructure; product-agnostic; offline. A wallet
 * or product that verifies internally can interop with or compare against this
 * profile, or ignore it. NOTHING here verifies each product's real output
 * schema, and nothing claims endorsement, partnership, funding, merge,
 * compensation, or customer. CONTRACT_COMPLETE != VERIFIED; VERIFIED != SAFE.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAdapter, adapterContractConformance } from "../adapters/contract.mjs";
import { adapt, runConformance, PROFILE_VERSION } from "./index.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "..");

/** Sorted list of product package names (directories under packages/). */
export function listProducts() {
  return readdirSync(PACKAGES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/** Adapter for ANY product: product-agnostic; no product-internal reading; no network. */
export function adaptForProduct(product, input = {}) {
  return { product: String(product), ...adapt(input) };
}

/** Load committed conformance fixtures. */
export function loadFixtures() {
  const dir = join(HERE, "fixtures");
  return readdirSync(dir).filter((n) => n.endsWith(".json")).sort()
    .map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")));
}

/**
 * Run conformance in SEQUENCE over EVERY product. For each product:
 *  - existing six-method adapter contract conformance (CONTRACT_COMPLETE, not VERIFIED/SAFE);
 *  - my product-agnostic CoreGuard Verification Profile kit over committed fixtures.
 * A per-product real-output-schema check is NOT performed; nothing is inferred.
 */
export function runSequenceConformance() {
  const fixtures = loadFixtures();
  const perProduct = listProducts().map((name) => {
    const adapter = createAdapter({ id: name, name, standard: [], runMode: "DRY_RUN" });
    const contract = adapterContractConformance(adapter);
    const kit = runConformance(fixtures);
    return {
      product: name,
      contractStatus: contract.status,           // CONTRACT_COMPLETE != VERIFIED
      contractVerdictCode: contract.verdictCode,
      kitOk: kit.ok, kitPassed: kit.passed, kitTotal: kit.total,
      productOutputSchemaVerified: false,        // honest: not checked per product
    };
  });
  return {
    profile: PROFILE_VERSION,
    total: perProduct.length,
    contractComplete: perProduct.filter((p) => p.contractVerdictCode === "CONTRACT_COMPLETE").length,
    kitPass: perProduct.filter((p) => p.kitOk).length,
    perProduct,
    note: "CONTRACT_COMPLETE != VERIFIED; VERIFIED != SAFE; kit runs committed fixtures per product, not each product's real verdict; no per-product output schema verified; no endorsement/funding/partnership/merge/compensation/customer; offline; independent verification infrastructure.",
  };
}
