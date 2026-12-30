// Cold verifier CLI for a CoreGuard Execution Assurance bundle.
//
// Usage:
//   node examples/execution-assurance/verify.mjs <packDir> \
//     --trust-anchor <path/outside/pack> --trust-anchor-pin sha256:... \
//     --expected-manifest-sha256 sha256:... --now <rfc3339Z> [--seen-decisions <file>]
//
// Exit 0 = EXECUTION ASSURANCE VERIFIED, 1 = CHAIN VERIFICATION FAILED,
// 2 = REJECTED (authentic records, disallowed or incomplete chain).
// The trust anchor and pins come from outside the pack; the verifier never
// reads a time, pin or key from inside the evidence pack.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyAssurance } from "./assurance.mjs";

export function parseVerifyArgs(argv) {
  const out = { packDir: null, anchorPath: null, anchorPin: null, manifestPin: null, now: null, seenDecisions: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--trust-anchor") out.anchorPath = next();
    else if (a === "--trust-anchor-pin") out.anchorPin = next();
    else if (a === "--expected-manifest-sha256") out.manifestPin = next();
    else if (a === "--now") out.now = next();
    else if (a === "--seen-decisions") out.seenDecisions = next();
    else if (a.startsWith("--")) throw new Error(`unknown argument ${a}`);
    else if (out.packDir === null) out.packDir = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!out.packDir) throw new Error("pack directory argument is required");
  return out;
}

export function printVerdict(result) {
  for (const check of result.checks) {
    console.log(`[${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
  }
  for (const failure of result.failures) {
    if (!result.checks.some((c) => !c.ok && c.code === failure.code)) console.log(`[FAIL] ${failure.code}: ${failure.message}`);
  }
  console.log("");
  console.log("NOT PROVEN by a verified bundle, stated plainly:");
  console.log("- It does not prove the work was correct, only that records match pinned keys and one chain.");
  console.log("- It does not prove the policy behind the decision was fair or that the issuer key was not stolen.");
  console.log("- It does not prove who operated a system beyond possession of the pinned role key.");
  console.log("- It carries no proof that money moved. Evaluation time is supplied by the verifier, not a trusted clock.");
  console.log("- Replay protection is a verifier-side consumed-decision set, not a distributed consensus store.");
  console.log("");
  console.log(`OUTCOME: ${result.outcome}`);
  return result.exitCode;
}

function main(argv) {
  let args;
  try {
    args = parseVerifyArgs(argv);
  } catch (error) {
    console.log(`[FAIL] arguments: ${error.message}`);
    console.log("OUTCOME: CHAIN VERIFICATION FAILED");
    return 1;
  }
  const result = verifyAssurance(args.packDir, {
    anchorPath: args.anchorPath,
    anchorPin: args.anchorPin,
    manifestPin: args.manifestPin,
    now: args.now,
    seenDecisions: args.seenDecisions,
  });
  return printVerdict(result);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}

export { main };
