/**
 * scaffold.mjs — `coreguard-verification/1` starter / CLI scaffold.
 *
 * Anyone (individual, company, wallet, product) can generate a minimal,
 * honest, product-agnostic adapter + conformance fixture + README, then run
 * the one-command kit offline. Generates SOURCE ONLY; writes nothing itself;
 * no network; no issuer-side trust; nothing inferred. Adoption is the user's
 * decision; nothing is verified about your product's real output schema.
 * CONTRACT_COMPLETE != VERIFIED; VERIFIED != SAFE.
 *
 * Usage: `node packages/verification-profile/scaffold.mjs <product>` prints
 * {adapterSource, fixture, readme}. `node ...scaffold.mjs` prints JSON.
 */
import { PROFILE_VERSION } from "./index.mjs";
import { pathToFileURL } from "node:url";

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function scaffoldAdapter(product) {
  const name = String(product ?? "").toLowerCase();
  if (!NAME_RE.test(name)) throw new TypeError(`scaffoldAdapter: invalid product name ${JSON.stringify(product)}`);

  const adapterSource = `// ${name}: CoreGuard Verification Profile adapter (${PROFILE_VERSION})
// Product-agnostic; no issuer-side trust; no network; nothing inferred from prose.
import { adaptForProduct } from "<path-to-coreguard>/packages/verification-profile/products.mjs";

// Wrap YOUR verdict + optional trace. receiver_policy absent => "not declared".
// You supply caller-side data only; verify independently; VERIFIED != SAFE.
export function adapt${name.replace(/(^|-)([a-z])/g, (_, __, c) => c.toUpperCase())}(input = {}) {
  return adaptForProduct(${JSON.stringify(name)}, input); // { verdict, trace?, declared?, source? }
}
`;

  const fixture = {
    name: `${name}-not-declared`,
    input: { declared: null, trace: { decision_after: { decision: "proceed" }, mover: null }, verdict: { steps: [{ outcome: "verified" }], notChecked: [] } },
    expect: { result: "not declared" },
  };

  const readme = `# ${name} + CoreGuard Verification Profile

\`\`\`bash
# one command, offline:
node packages/verification-profile/conformance.mjs
node packages/verification-profile/sequential-conformance.mjs
\`\`\`

Adapter + a conformance fixture are generated. **Add your own cases**; a fixture nobody runs is a claim, not a test; a missing expectation or mismatch FAILS.

Boundary: **CONTRACT_COMPLETE != VERIFIED; VERIFIED != SAFE.** Nothing here verifies your product's real output schema, and nothing claims endorsement, partnership, funding, merge, compensation, or customer. Verify independently; no lock-in; no hosted check; offline.`;

  return { product: name, profile: PROFILE_VERSION, adapterSource, fixture, readme };
}

// CLI
if (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = scaffoldAdapter(process.argv[2] ?? "my-product");
  console.log(JSON.stringify(out, null, 2));
}
