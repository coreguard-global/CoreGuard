/**
 * Independent wire-level check for x402-foundation/x402#4293 and the additive
 * route failure-response callbacks proposed in x402-foundation/x402#4308.
 *
 * Runs against a TypeScript source checkout of @x402/core (the package's
 * src/ tree plus its test mocks). It drives the real x402HTTPResourceServer
 * and x402ResourceServer classes with a fake facilitator only:
 *
 *   A. onAfterVerify abort  -> custom callback (if present) or default 402
 *   B. settlement failure   -> custom callback (if present) or default 402
 *
 * It prints a JSON report. This script is intentionally outside the CoreGuard
 * test suite because it imports an external checkout; run it with the tsx
 * that belongs to the @x402/core checkout under test.
 *
 * Example:
 *   cd <x402>/typescript/packages/core
 *   npx tsx <CoreGuard>/examples/x402-issue-4293/wire-check.ts --core .
 */

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRecoveryRouteCallbacks } from "./recovery-callbacks.mjs";

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const coreDir = resolve(arg("--core", ".") as string);
const coreLabel = arg("--label", coreDir) as string;
const outPath = arg("--out", null);

const mod = (rel: string) => import(pathToFileURL(join(coreDir, rel)).href);

const { x402HTTPResourceServer } = await mod("src/http/x402HTTPResourceServer.ts");
const { x402ResourceServer } = await mod("src/server/x402ResourceServer.ts");
const httpMod = await mod("src/http/index.ts");
const mocks = await mod("test/mocks/index.ts");

const encodePaymentSignatureHeader = httpMod.encodePaymentSignatureHeader;
const decodePaymentResponseHeader = httpMod.decodePaymentResponseHeader;
const {
  MockFacilitatorClient,
  MockSchemeNetworkServer,
  buildPaymentPayload,
  buildPaymentRequirements,
  buildSettleResponse,
  buildSupportedResponse,
  buildVerifyResponse,
} = mocks;

const network = "eip155:8453";
const requirements = buildPaymentRequirements({
  scheme: "exact",
  network,
  payTo: "0xabc",
  asset: "USDC",
  amount: "1000000",
});
const payload = buildPaymentPayload({ accepted: requirements });
const paymentHeader = encodePaymentSignatureHeader(payload);

const adapter = {
  getHeader: (name: string) => (name.toLowerCase() === "payment-signature" ? paymentHeader : undefined),
  getMethod: () => "POST",
  getPath: () => "/buy",
  getUrl: () => "https://example.com/buy",
  getAcceptHeader: () => "application/json",
  getUserAgent: () => "CoreGuard-wire-check",
};
const context = { adapter, path: "/buy", method: "POST", paymentHeader };

function pickHeaders(headers: unknown, names: string[]) {
  const h = new Headers((headers ?? {}) as HeadersInit);
  const out: Record<string, string> = {};
  for (const n of names) {
    const v = h.get(n);
    if (v !== null) out[n] = v;
  }
  return out;
}

function describeResponse(response: any) {
  const headers = pickHeaders(response?.headers, [
    "retry-after",
    "cache-control",
    "payment-required",
    "payment-response",
    "content-type",
  ]);
  let receiptTransaction: string | null = null;
  if (headers["payment-response"]) {
    try {
      receiptTransaction = decodePaymentResponseHeader(headers["payment-response"])?.transaction ?? null;
    } catch {
      receiptTransaction = null;
    }
  }
  return {
    status: response?.status ?? null,
    headers,
    body: response?.body ?? null,
    hasPaymentRequiredChallenge: Object.prototype.hasOwnProperty.call(headers, "payment-required"),
    hasRetryAfter: Object.prototype.hasOwnProperty.call(headers, "retry-after"),
    receiptTransaction,
  };
}

async function makeServer({ abortReason = null, settleFailure = null }: { abortReason?: string | null; settleFailure?: any }) {
  const facilitator = new MockFacilitatorClient(
    buildSupportedResponse({ kinds: [{ x402Version: 2, scheme: "exact", network }] }),
    buildVerifyResponse({ isValid: true }),
  );
  if (settleFailure) facilitator.setSettleResponse(settleFailure);
  const server = new x402ResourceServer(facilitator);
  server.register(network, new MockSchemeNetworkServer("exact"));
  await server.initialize();
  if (abortReason) {
    server.onAfterVerify(async () => ({ abort: true, reason: abortReason, message: "retry the same payment" }));
  }
  return server;
}

function routeBase() {
  return { accepts: { scheme: "exact", network, payTo: "0xabc", price: "$1.00" } };
}

const callbacks = createRecoveryRouteCallbacks({ retryAfterSeconds: 2, transaction: "0xsubmitted" });

// Control: stock route (no callbacks configured) -> what the issue reports today.
const stockServer = await makeServer({ abortReason: "payment_in_progress" });
const stockHttp = new x402HTTPResourceServer(stockServer, { "POST /buy": routeBase() });
const stockAbort = await stockHttp.processHTTPRequest(context);

const stockSettleServer = await makeServer({
  settleFailure: buildSettleResponse({
    success: false,
    errorReason: "payment_unresolved",
    transaction: "0xsubmitted",
    network,
  }),
});
const stockSettleHttp = new x402HTTPResourceServer(stockSettleServer, { "POST /buy": routeBase() });
const stockSettle = await stockSettleHttp.processSettlement(payload, requirements, undefined, { request: context });

// Candidate: the same routes with the recovery callbacks from PR #4308 wired.
const stockWithCallbackServer = await makeServer({ abortReason: "payment_in_progress" });
const withCallbackRoute = {
  ...routeBase(),
  verificationFailedResponse: callbacks.verificationFailedResponse,
  settlementFailedResponse: callbacks.settlementFailedResponse,
};
const withCallbackHttp = new x402HTTPResourceServer(stockWithCallbackServer, { "POST /buy": withCallbackRoute });
const abortWithCallback = await withCallbackHttp.processHTTPRequest(context);

const settleWithCallbackServer = await makeServer({
  settleFailure: buildSettleResponse({
    success: false,
    errorReason: "payment_unresolved",
    transaction: "0xsubmitted",
    network,
  }),
});
const settleWithCallbackHttp = new x402HTTPResourceServer(settleWithCallbackServer, {
  "POST /buy": withCallbackRoute,
});
const settleWithCallback = await settleWithCallbackHttp.processSettlement(payload, requirements, undefined, {
  request: context,
});

// Negative control: an ordinary invalid verification must keep a 402 when the
// callback declines it (invalid_signature is not a recovery state).
const invalidServer = await makeServer({});
invalidServer.onAfterVerify(async () => ({ abort: true, reason: "invalid_signature" }));
const invalidHttp = new x402HTTPResourceServer(invalidServer, { "POST /buy": withCallbackRoute });
const invalidWithCallback = await invalidHttp.processHTTPRequest(context);

// Observation: the literal route-callback example published in PR #4308's
// README at 9265d777 puts Retry-After: 5 on the 503 payment_unresolved branch.
// Measure what that example actually emits on the candidate checkout.
const readmeVerificationFailedResponse = (_request: any, failure: any) => {
  if (failure.invalidReason === "payment_in_progress") {
    return {
      status: 409,
      headers: { "Retry-After": "2" },
      body: { error: "operation_in_flight", retry: "same_payment" },
    };
  }
};
const readmeSettlementFailedResponse = (_request: any, failure: any) => {
  if (failure.errorReason === "payment_unresolved") {
    return {
      status: 503,
      headers: { "Retry-After": "5" },
      body: { error: "payment_unresolved", transaction: failure.transaction },
    };
  }
};
const readmeRoute = {
  ...routeBase(),
  verificationFailedResponse: readmeVerificationFailedResponse,
  settlementFailedResponse: readmeSettlementFailedResponse,
};
const readmeSettleServer = await makeServer({
  settleFailure: buildSettleResponse({
    success: false,
    errorReason: "payment_unresolved",
    transaction: "0xsubmitted",
    network,
  }),
});
const readmeHttp = new x402HTTPResourceServer(readmeSettleServer, { "POST /buy": readmeRoute });
const readmeSettle = await readmeHttp.processSettlement(payload, requirements, undefined, { request: context });
const readmeSettlement = describeResponse(readmeSettle.response ?? readmeSettle);

const report = {
  check: "x402-issue-4293-wire-check",
  coreLabel,
  generatedBy: "examples/x402-issue-4293/wire-check.ts",
  control: {
    verificationAbort: describeResponse(stockAbort.response),
    settlementFailure: describeResponse(stockSettle.response ?? stockSettle),
  },
  candidateCallbacks: {
    verificationAbort: describeResponse(abortWithCallback.response),
    settlementFailure: describeResponse(settleWithCallback.response ?? settleWithCallback),
    ordinaryInvalidKeeps402: describeResponse(invalidWithCallback.response),
  },
  observations: {
    readmeExample503: readmeSettlement,
    readmeExampleFindings:
      readmeSettlement.status === 503 && readmeSettlement.hasRetryAfter
        ? [
            "PR #4308 README example emits Retry-After on 503 payment_unresolved; recovery extension section 5.1(7) says the 503 MUST NOT carry Retry-After",
          ]
        : [],
  },
};

const candidate = report.candidateCallbacks;
const assertions = {
  "custom 409 survives an afterVerify abort":
    candidate.verificationAbort.status === 409 &&
    candidate.verificationAbort.hasRetryAfter &&
    !candidate.verificationAbort.hasPaymentRequiredChallenge &&
    candidate.verificationAbort.body?.error === "operation_in_flight",
  "custom 503 survives a settlement failure with no Retry-After":
    candidate.settlementFailure.status === 503 &&
    !candidate.settlementFailure.hasRetryAfter &&
    !candidate.settlementFailure.hasPaymentRequiredChallenge &&
    candidate.settlementFailure.body?.error === "payment_unresolved",
  "custom settlement failure preserves the settlement response header":
    candidate.settlementFailure.receiptTransaction === "0xsubmitted",
  "custom failure is no-store":
    candidate.verificationAbort.headers["cache-control"] === "no-store" &&
    candidate.settlementFailure.headers["cache-control"] === "no-store",
  "ordinary invalid verification still gets 402":
    candidate.ordinaryInvalidKeeps402.status === 402,
  "control still reproduces the issue on stock code (abort gets 402)":
    report.control.verificationAbort.status === 402,
  "control still reproduces the issue on stock code (settlement failure gets 402)":
    report.control.settlementFailure.status === 402,
};

(report as any).assertions = assertions;
(report as any).ok = Object.values(assertions).every(Boolean);

console.log(JSON.stringify(report, null, 2));

if (outPath) {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(resolve(outPath), JSON.stringify(report, null, 2) + "\n", "utf8");
}
process.exitCode = (report as any).ok ? 0 : 1;
