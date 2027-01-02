#!/usr/bin/env node
/**
 * x402-free-api-replay.mjs - replay biubrave's free historical fixture against
 * the BIU x402 verifier (CoreGuard issue #146) and cross-check each verdict
 * with CoreGuard's pure receipt rules.
 *
 * Live, explicit-only: this script makes exactly two serial free POST checks
 * against a third-party read-only endpoint. It is NOT part of `npm test` and
 * must not be added to a `bash` fence in docs (the docs-node contract executes
 * those). No wallet, signature, registration or payment is used. No retry on
 * HTTP, transport or envelope errors.
 *
 * Exit code 0 only when both expected outcomes match AND the offline cross-check
 * agrees; 1 otherwise.
 */
import { pathToFileURL } from "node:url";
import {
  crossCheckExternalVerifierResponse,
  validateBiuEnvelope,
} from "../packages/agent-commerce/x402-external-verifier.mjs";

// BIU is retiring the legacy host api.444.loc.cc on 2027-01-05; the same free
// endpoint now lives at api.usebiu.com (BIU notice, issue #146 comment 8216737908).
export const FREE_ENDPOINT = "https://api.usebiu.com/v1/x402/verify";

export const SEPOLIA_SAMPLE = Object.freeze({
  network: "eip155:84532",
  transaction: "0x6bfdb4197b545999a38e90e02370c69d85d351f2e6fb558a0cc9a4e3c7336eec",
  payTo: "0x000000000000000000000000000000000000dEaD",
  amount: "1000",
  payer: "0x5c2ff2126359b7acdd73b49b744508d4672875af",
  authorizationNonce: "0x5407983eab22706a4724b8e9b1eae89225404a3fb2f39eb1b169aa2833502863",
});

export const REPLAY_CASES = Object.freeze([
  Object.freeze({ name: "exact-amount", amount: "1000", expectedVerdict: "settled", expectedBoundBy: "authorization" }),
  Object.freeze({ name: "amount-plus-one", amount: "1001", expectedVerdict: "rejected", expectedBoundBy: null }),
]);

/**
 * One free check, no retry. Returns the observation envelope; a non-checked
 * status is inconclusive, never evidence of a failed payment.
 */
export async function verifyViaFreeApi(request, { fetcher = globalThis.fetch, endpoint = FREE_ENDPOINT, timeoutMs = 20_000 } = {}) {
  const observation = {
    checkedAt: new Date().toISOString(),
    endpoint,
    httpStatus: null,
    cfRay: null,
    retryAfter: null,
    status: "unchecked",
    result: null,
    error: null,
  };
  try {
    const response = await fetcher(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
    observation.httpStatus = response.status;
    observation.cfRay = response.headers.get("cf-ray");
    observation.retryAfter = response.headers.get("retry-after");
    if (!response.ok) {
      return { ...observation, status: "http-error", error: `HTTP ${response.status}: check not completed; this does not establish payment failure.` };
    }
    const result = await response.json();
    const envelope = validateBiuEnvelope(result);
    if (!envelope.valid) {
      return { ...observation, status: "invalid-response", error: `Unexpected verifier envelope (${envelope.issues.join(",")}); keep payment status unknown.` };
    }
    return { ...observation, status: "checked", result };
  } catch (error) {
    return { ...observation, status: "request-error", error: `${error?.name ?? "Error"}: check not completed; do not automatically pay or resubmit settlement.` };
  }
}

/**
 * Two serial checks. Writes one JSON line per case through `write`. Stops on
 * the first non-checked observation. Returns true only when every expected
 * outcome matched and the offline cross-check agreed.
 */
export async function runReplay({ fetcher = globalThis.fetch, write = () => {}, endpoint = FREE_ENDPOINT, now = () => new Date().toISOString() } = {}) {
  let allMatched = true;
  for (const testCase of REPLAY_CASES) {
    const request = { ...SEPOLIA_SAMPLE, amount: testCase.amount };
    const startedAt = now();
    const observation = await verifyViaFreeApi(request, { fetcher, endpoint });
    const finishedAt = now();
    const crossCheck = observation.status === "checked"
      ? crossCheckExternalVerifierResponse({ request, response: observation.result })
      : null;
    const expectedCross = testCase.expectedVerdict === "settled" ? "AGREES_SETTLED" : "AGREES_REJECTED";
    const matched = observation.status === "checked"
      && observation.result.verdict === testCase.expectedVerdict
      && (testCase.expectedBoundBy === null || observation.result.boundBy === testCase.expectedBoundBy)
      && crossCheck !== null
      && crossCheck.verdict === expectedCross;
    write(JSON.stringify({
      case: testCase.name,
      request,
      expectedVerdict: testCase.expectedVerdict,
      expectedCrossCheck: expectedCross,
      startedAt,
      finishedAt,
      matched,
      observation,
      crossCheck,
    }));
    allMatched &&= matched;
    if (observation.status !== "checked") break;
  }
  return allMatched;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = (await runReplay({ write: (line) => console.log(line) })) ? 0 : 1;
}
