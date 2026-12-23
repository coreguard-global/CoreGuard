/**
 * Independent wire-level check for x402-foundation/x402 PR #4094
 * ("feat(fetch): hold the signed payment per purchase and reconcile before
 * signing again") at its pinned head f5b58455f1d352b6a6b52c08457c7b2df349fbf5.
 *
 * It drives the real PR source (wrapFetchWithPayment from @x402/fetch plus the
 * real x402Client / x402HTTPClient and header codecs from @x402/core) against a
 * fake HTTP transport and a counting scheme client. No network, no keys, no
 * signer, no facilitator, no funds.
 *
 * The fake transport only counts which payment payload id was presented on each
 * request and returns canned HTTP responses. It never claims two on-chain
 * settlements; it measures whether the wrapper creates a second payload for the
 * same purchase and under which conditions.
 *
 * Build @x402/core first so the fetch package and this harness share the same
 * built module instance, then run with the tsx that belongs to the fetch
 * package in the checkout under test:
 *   cd <x402>/typescript
 *   corepack pnpm install --filter @x402/fetch... --frozen-lockfile --ignore-scripts
 *   corepack pnpm --filter @x402/core run build
 *   cd packages/http/fetch
 *   ./node_modules/.bin/tsx <CoreGuard>/examples/x402-pr4094-outcome-hold/wire-check.ts \
 *     --x402 <x402>/typescript --label pr4094-f5b58455 --expect current --out evidence.json
 *
 * --expect current asserts the defect-present behavior at PR head.
 * --expect fixed asserts the hardening behavior (apply reference-hardening.patch).
 */

import { readFile, writeFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const x402 = resolve(arg("--x402", "/tmp/x402-pr4094/typescript") as string);
const label = arg("--label", "pr4094-f5b58455") as string;
const outPath = arg("--out", null);
const expectProfile = (arg("--expect", "current") as string) === "fixed" ? "fixed" : "current";

const NETWORK = "eip155:84532";
const ASSET = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAY_TO = "0x1234567890123456789012345678901234567890";
const WINDOW_SECONDS = 600;
const RESOURCE_URL = "https://api.example.com/paid";

type SchemeState = {
  signCalls: number;
  ids: string[];
  presented: string[];
  reconcile: string[];
  payloads: Array<Record<string, any>>;
};

type SchemeOptions = {
  onSign?: (call: number, state: SchemeState) => Promise<void> | void;
  reconcile?: (payload: Record<string, any>, state: SchemeState) => Promise<string> | string;
  schemeHooks?: Record<string, any>;
  x402Version?: number;
  maxTimeoutSeconds?: number;
};

function freshState(): SchemeState {
  return { signCalls: 0, ids: [], presented: [], reconcile: [], payloads: [] };
}

function makeScheme(state: SchemeState, opts: SchemeOptions = {}) {
  const version = opts.x402Version ?? 2;
  const maxTimeout = opts.maxTimeoutSeconds ?? WINDOW_SECONDS;
  return {
    scheme: "exact",
    ...(opts.schemeHooks ? { schemeHooks: opts.schemeHooks } : {}),
    async createPaymentPayload(_x402Version: number, reqs: Record<string, any>) {
      state.signCalls += 1;
      const id = `pay-${state.signCalls}`;
      state.ids.push(id);
      if (opts.onSign) {
        await opts.onSign(state.signCalls, state);
      }
      const localNow = Date.now();
      const payload: Record<string, any> = {
        x402Version: version,
        payload: {
          id,
          authorization: {
            from: "0xBuyer",
            nonce: `0xnonce-${id}`,
            validBefore: String(Math.floor(localNow / 1000) + (reqs.maxTimeoutSeconds ?? maxTimeout)),
          },
        },
      };
      state.payloads.push(payload);
      return payload;
    },
    async reconcilePaymentPayload(paymentPayload: Record<string, any>) {
      state.reconcile.push(paymentPayload.payload.id);
      if (opts.reconcile) {
        return await opts.reconcile(paymentPayload, state);
      }
      return "unknown";
    },
  };
}

async function main() {
  const fetchSrc = await import(
    pathToFileURL(join(x402, "packages/http/fetch/src/index.ts")).href
  );
  // Built from the same @x402/core source the fetch package resolves through its
  // package exports, so the wrapper and this harness share one module instance.
  const coreClient = await import(
    pathToFileURL(join(x402, "packages/core/dist/esm/client/index.mjs")).href
  );
  const coreHttp = await import(
    pathToFileURL(join(x402, "packages/core/dist/esm/http/index.mjs")).href
  );

  const { wrapFetchWithPayment, PaymentOutcomeUnknownError } = fetchSrc as any;
  const { x402Client } = coreClient as any;
  const { encodePaymentRequiredHeader, encodePaymentResponseHeader, decodePaymentSignatureHeader } =
    coreHttp as any;

  const fetchPackage = JSON.parse(
    await readFile(join(x402, "packages/http/fetch/package.json"), "utf8"),
  );
  const corePackage = JSON.parse(
    await readFile(join(x402, "packages/core/package.json"), "utf8"),
  );
  const prHead = arg("--head", "f5b58455f1d352b6a6b52c08457c7b2df349fbf5");

  function requirements() {
    return {
      scheme: "exact",
      network: NETWORK,
      asset: ASSET,
      amount: "1000000",
      payTo: PAY_TO,
      maxTimeoutSeconds: WINDOW_SECONDS,
      extra: {},
    };
  }

  function paymentRequired(extra: Record<string, any> = {}) {
    return {
      x402Version: 2,
      resource: { url: RESOURCE_URL, description: "paid test resource", mimeType: "application/json" },
      accepts: [requirements()],
      ...extra,
    };
  }

  function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  function initial402() {
    const pr = paymentRequired();
    return jsonResponse(402, pr, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(pr) });
  }

  function settleHeader(settle: Record<string, any>) {
    return encodePaymentResponseHeader({
      network: NETWORK,
      transaction: "",
      ...settle,
    });
  }

  function makeTransport(handler: (rec: Record<string, any>, req: Request, calls: any[]) => any) {
    const calls: any[] = [];
    const fn = (async (input: any) => {
      const req = input as Request;
      const rawHeader =
        req.headers.get("PAYMENT-SIGNATURE") || req.headers.get("X-PAYMENT") || null;
      let paymentId: string | null = null;
      if (rawHeader) {
        try {
          const decoded = decodePaymentSignatureHeader(rawHeader);
          paymentId = decoded?.payload?.id ?? null;
        } catch {
          paymentId = "decode-error";
        }
      }
      const rec = {
        call: calls.length + 1,
        method: req.method,
        url: req.url,
        header: rawHeader ? (req.headers.get("PAYMENT-SIGNATURE") ? "PAYMENT-SIGNATURE" : "X-PAYMENT") : null,
        paymentId,
      };
      calls.push(rec);
      return await handler(rec, req, calls);
    }) as any;
    fn.calls = calls;
    return fn;
  }

  function makeClient(scheme: any, v1 = false) {
    const client = new x402Client();
    client.setSpendControls(false);
    if (v1) {
      client.registerV1("base-sepolia", scheme);
    } else {
      client.register(NETWORK, scheme);
    }
    return client;
  }

  async function withFakeClock<T>(startMs: number, fn: (setNow: (ms: number) => void) => Promise<T>) {
    const realNow = Date.now;
    let now = startMs;
    Date.now = () => now;
    try {
      return await fn((ms: number) => {
        now = ms;
      });
    } finally {
      Date.now = realNow;
    }
  }

  const scenarios: any[] = [];
  async function scenario(id: string, title: string, run: () => Promise<any>) {
    try {
      const result = await run();
      const { fixedAssertions, advisory, ...rest } = result;
      const assertions =
        expectProfile === "fixed" && fixedAssertions ? fixedAssertions : result.assertions;
      scenarios.push({
        id,
        title,
        ...rest,
        ...(advisory ? { advisory } : {}),
        assertions,
      });
    } catch (error) {
      scenarios.push({
        id,
        title,
        harnessError: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
    }
  }

  // Control 1: re-presentation works for the simple ambiguous case.
  await scenario(
    "CONTROL_REPRESENT_THEN_DELIVER",
    "Control: a held payment is re-presented on retry and delivered once",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state);
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (state.presented.length === 1) return new Response(null, { status: 502 });
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      const second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          firstStatus: first.status,
          secondStatus: second.status,
          signCalls: state.signCalls,
          presented: state.presented,
        },
        assertions: {
          first502: first.status === 502,
          secondDelivered: second.status === 200,
          oneSignature: state.signCalls === 1,
          samePayloadRePresented: state.presented.length === 2 && state.presented[0] === state.presented[1],
        },
      };
    },
  );

  // Control 2: a definite settle failure releases the hold and signs fresh.
  await scenario(
    "CONTROL_DEFINITE_FAILURE_SIGNS_FRESH",
    "Control: a definite facilitator failure releases the hold and signs fresh",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state);
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (state.presented.length === 1) {
          return jsonResponse(
            500,
            { error: "settle failed" },
            {
              "PAYMENT-RESPONSE": settleHeader({
                success: false,
                errorReason: "insufficient_funds",
                transaction: "",
              }),
            },
          );
        }
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      const second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          firstStatus: first.status,
          secondStatus: second.status,
          signCalls: state.signCalls,
          presented: state.presented,
        },
        assertions: {
          firstFailed: first.status === 500,
          secondDelivered: second.status === 200,
          freshSignature: state.signCalls === 2,
          differentPayload:
            state.presented.length === 2 && state.presented[0] !== state.presented[1],
        },
      };
    },
  );

  // Finding A: a snake_case ambiguous reason drops the hold.
  await scenario(
    "AMBIGUOUS_SNAKE_CASE_REASON_DROPS_HOLD",
    "Finding: snake_case errorReason upstream_timeout with empty transaction is treated as definite and drops the hold",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state);
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (state.presented.length === 1) {
          return jsonResponse(
            500,
            { error: "upstream timeout" },
            {
              "PAYMENT-RESPONSE": settleHeader({
                success: false,
                errorReason: "upstream_timeout",
                transaction: "",
              }),
            },
          );
        }
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      const second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          firstStatus: first.status,
          secondStatus: second.status,
          signCalls: state.signCalls,
          presented: state.presented,
          reconcileCalls: state.reconcile.length,
        },
        assertions: {
          firstReturned500: first.status === 500,
          holdDroppedAndSecondSignedFresh: state.signCalls === 2,
          twoDistinctPayloadsPresented:
            state.presented.length === 2 && state.presented[0] !== state.presented[1],
          noReconcileCalled: state.reconcile.length === 0,
        },
        fixedAssertions: {
          firstReturned500: first.status === 500,
          oneSignatureForPurchase: state.signCalls === 1,
          ambiguousReasonKeptHold: state.reconcile.length === 0,
          rePresentedSamePayload:
            state.presented.length === 2 && state.presented[0] === state.presented[1],
          secondDelivered: second.status === 200,
        },
      };
    },
  );

  // Finding B: overlapping calls for the same purchase both sign.
  await scenario(
    "OVERLAPPING_CALLS_BOTH_SIGN",
    "Finding: two overlapping calls for one purchase both pass the empty hold and sign",
    async () => {
      const state = freshState();
      let releaseGate: () => void = () => {};
      const gate = new Promise<void>((resolveGate) => {
        releaseGate = resolveGate;
      });
      let signalStarted: () => void = () => {};
      const started = new Promise<void>((resolveStarted) => {
        signalStarted = resolveStarted;
      });
      let pauseFirst = true;
      const scheme = makeScheme(state, {
        onSign: async (call) => {
          if (call === 1 && pauseFirst) {
            signalStarted();
            await gate;
          }
        },
      });
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const call1 = wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      await started;
      const call2 = wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      // Let call 2 finish signing and delivering while call 1 is paused in sign.
      for (let i = 0; i < 200 && state.signCalls < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
      }
      pauseFirst = false;
      releaseGate();
      const [r1, r2] = await Promise.all([call1, call2]);
      return {
        observed: {
          statuses: [r1.status, r2.status],
          signCalls: state.signCalls,
          ids: state.ids,
          presented: state.presented,
        },
        assertions: {
          bothCompleted: r1.status === 200 && r2.status === 200,
          twoSignaturesForOnePurchase: state.signCalls === 2,
          twoDistinctPayloadIds: state.ids.length === 2 && state.ids[0] !== state.ids[1],
        },
        fixedAssertions: {
          bothCompleted: r1.status === 200 && r2.status === 200,
          singleSignatureForOnePurchase: state.signCalls === 1,
          singlePayloadId: state.ids.length === 1 && state.ids[0] === "pay-1",
        },
      };
    },
  );

  // Finding B2: the post-window reconcile path has the same overlap race.
  await scenario(
    "POST_WINDOW_OVERLAP_BOTH_SIGN_FRESH",
    "Finding: two overlapping calls after the window both reconcile and both sign fresh",
    async () => {
      const state = freshState();
      const start = 1_700_000_000_000;
      let releaseGate: () => void = () => {};
      const gate = new Promise<void>((resolveGate) => {
        releaseGate = resolveGate;
      });
      let reconcileCalls = 0;
      let phase = "setup";
      const scheme = makeScheme(state, {
        reconcile: async () => {
          reconcileCalls += 1;
          await gate;
          return "unsettled";
        },
      });
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (phase === "setup") return new Response(null, { status: 502 });
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      let statuses: number[] = [];
      await withFakeClock(start, async (setNow) => {
        const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
        if (first.status !== 502) throw new Error(`setup expected 502, got ${first.status}`);
        setNow(start + WINDOW_SECONDS * 1000 + 16_000);
        phase = "after-window";
        const p1 = wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
        const p2 = wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
        for (let i = 0; i < 200 && reconcileCalls < 1; i += 1) {
          await new Promise((r) => setTimeout(r, 5));
        }
        // Give the second call time to enter resolvePayload (shared in a fixed build).
        await new Promise((r) => setTimeout(r, 30));
        releaseGate();
        const [r1, r2] = await Promise.all([p1, p2]);
        statuses = [r1.status, r2.status];
      });
      return {
        observed: {
          statuses,
          signCalls: state.signCalls,
          ids: state.ids,
          presented: state.presented,
          reconcileCalls: state.reconcile.length,
        },
        assertions: {
          setupSignedOnce: state.ids[0] === "pay-1",
          twoFreshSignaturesAfterExpiry: state.signCalls === 3,
          distinctFreshIds: state.ids.length === 3 && state.ids[1] !== state.ids[2],
          bothReconciled: reconcileCalls === 2,
        },
        fixedAssertions: {
          setupSignedOnce: state.ids[0] === "pay-1",
          oneFreshSignatureAfterExpiry: state.signCalls === 2,
          freshIdDistinct: state.ids.length === 2 && state.ids[1] !== "pay-1",
          reconcileSharedBetweenCalls: reconcileCalls === 1,
          bothDelivered: statuses.length === 2 && statuses.every((code) => code === 200),
        },
      };
    },
  );

  // Finding C: hook-driven corrective 402 re-presents the stale payload.
  await scenario(
    "HOOK_RECOVERY_REPRESENTS_STALE_PAYLOAD",
    "Finding: hook-driven corrective 402 stays on the held payload instead of signing fresh",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state, {
        schemeHooks: {
          onPaymentResponse: async (ctx: any) => {
            if (
              ctx.paymentRequired &&
              ctx.paymentRequired.error === "cumulative_amount_mismatch"
            ) {
              return { recovered: true };
            }
            return undefined;
          },
        },
      });
      let paidCount = 0;
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        paidCount += 1;
        if (paidCount === 1) {
          const corrective = paymentRequired({ error: "cumulative_amount_mismatch" });
          return jsonResponse(402, corrective, {
            "PAYMENT-REQUIRED": encodePaymentRequiredHeader(corrective),
          });
        }
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const response = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          finalStatus: response.status,
          signCalls: state.signCalls,
          presented: state.presented,
        },
        assertions: {
          retryDelivered: response.status === 200,
          retryRePresentedSamePayload:
            state.presented.length === 2 && state.presented[0] === state.presented[1],
          didNotSignFreshForCorrectedState: state.signCalls === 1,
        },
        fixedAssertions: {
          retryDelivered: response.status === 200,
          signedFreshForCorrectedState: state.signCalls === 2,
          twoDistinctPayloads:
            state.presented.length === 2 && state.presented[0] !== state.presented[1],
        },
      };
    },
  );

  // Finding D: a hold whose scheme reconciles "unknown" is never released.
  await scenario(
    "UNKNOWN_RECONCILE_IS_STICKY",
    "Finding: reconcile unknown after the window keeps re-presenting the expired payload forever; release requires an explicit call",
    async () => {
      const state = freshState();
      const start = 1_700_000_000_000;
      const scheme = makeScheme(state, { reconcile: () => "unknown" });
      let released = false;
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (released && state.presented.length >= 3) return jsonResponse(200, { ok: true });
        return new Response(null, { status: 502 });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      let error2: any = null;
      let error3: any = null;
      let releaseApiPresent = false;
      let releaseResult: boolean | null = null;
      let thirdStatus: number | null = null;
      let reconcileAfterSecond = 0;
      await withFakeClock(start, async (setNow) => {
        await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
        setNow(start + WINDOW_SECONDS * 1000 + 16_000);
        error2 = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" }).catch((e: any) => e);
        reconcileAfterSecond = state.reconcile.length;
        if (typeof (wrapped as any).releaseHeldPayment === "function") {
          releaseApiPresent = true;
          releaseResult = await (wrapped as any).releaseHeldPayment(RESOURCE_URL, {
            method: "POST",
            body: "same-body",
          });
          released = true;
          const third = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" }).catch((e: any) => e);
          thirdStatus = third?.status ?? null;
        } else {
          setNow(start + WINDOW_SECONDS * 1000 + 600_000);
          error3 = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" }).catch((e: any) => e);
        }
      });
      return {
        observed: {
          error2Name: error2?.name ?? null,
          error2Status: error2?.response?.status ?? null,
          error3Name: error3?.name ?? null,
          releaseApiPresent,
          releaseResult,
          thirdStatus,
          signCalls: state.signCalls,
          presented: state.presented,
          reconcileCalls: state.reconcile.length,
          reconcileAfterSecond,
        },
        assertions: {
          unknownNeverSignsFresh: state.signCalls === 1,
          alwaysRePresentsExpiredPayload:
            state.presented.length === 3 && state.presented.every((id) => id === "pay-1"),
          throwsPaymentOutcomeUnknown:
            error2 instanceof PaymentOutcomeUnknownError &&
            error3 instanceof PaymentOutcomeUnknownError,
          stillStickyTenMinutesLater: reconcileAfterSecond >= 1 && state.reconcile.length >= 2,
        },
        fixedAssertions: {
          unknownThrowsBeforeRelease: error2 instanceof PaymentOutcomeUnknownError,
          releaseApiPresent,
          releaseReturnsTrue: releaseResult === true,
          signsFreshOnlyAfterRelease:
            state.signCalls === 2 &&
            state.presented.length === 3 &&
            state.presented[2] === "pay-2",
          deliveredAfterRelease: thirdStatus === 200,
        },
      };
    },
  );

  // Finding E: represented + hook recovery returns a plain 502.
  await scenario(
    "REPRESENTED_RECOVERY_RETURNS_PLAIN_RESPONSE",
    "Finding: hook recovery on a re-presented call returns a plain 502 instead of PaymentOutcomeUnknownError",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state, {
        schemeHooks: {
          onPaymentResponse: async (ctx: any) => {
            if (
              ctx.paymentRequired &&
              ctx.paymentRequired.error === "cumulative_amount_mismatch"
            ) {
              return { recovered: true };
            }
            return undefined;
          },
        },
      });
      let paidCount = 0;
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        paidCount += 1;
        if (paidCount === 1) return new Response(null, { status: 502 });
        if (paidCount === 2) {
          const corrective = paymentRequired({ error: "cumulative_amount_mismatch" });
          return jsonResponse(402, corrective, {
            "PAYMENT-REQUIRED": encodePaymentRequiredHeader(corrective),
          });
        }
        return new Response(null, { status: 502 });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      let secondThrown: any = null;
      let second: any = null;
      try {
        second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      } catch (error) {
        secondThrown = error;
      }
      return {
        observed: {
          firstStatus: first.status,
          secondStatus: second?.status ?? null,
          secondThrownName: secondThrown?.name ?? null,
          signCalls: state.signCalls,
          presented: state.presented,
        },
        assertions: {
          first502: first.status === 502,
          secondReturnedPlain502:
            secondThrown === null && second !== null && second.status === 502,
          didNotThrowPaymentOutcomeUnknown:
            !(secondThrown instanceof PaymentOutcomeUnknownError),
          stillOnOneSignature: state.signCalls === 1,
        },
        fixedAssertions: {
          first502: first.status === 502,
          throwsPaymentOutcomeUnknown: secondThrown instanceof PaymentOutcomeUnknownError,
          signedFreshForRetry: state.signCalls === 2,
          retrySentFreshPayload:
            state.presented.length === 3 &&
            state.presented[0] === "pay-1" &&
            state.presented[2] === "pay-2",
        },
      };
    },
  );

  // Finding F: the hold is released before the paid response body is read.
  await scenario(
    "BODY_DROP_RELEASES_HOLD_BEFORE_CONSUMPTION",
    "Finding: hold is deleted at status < 400 before the caller reads the body, so a mid-body drop signs fresh",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state);
      let paidCount = 0;
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        paidCount += 1;
        if (paidCount === 1) {
          const stream = new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset while reading body"));
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      let bodyError: string | null = null;
      try {
        await first.text();
      } catch (error) {
        bodyError = error instanceof Error ? error.message : String(error);
      }
      const second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          firstStatus: first.status,
          bodyError,
          secondStatus: second.status,
          signCalls: state.signCalls,
          presented: state.presented,
        },
        assertions: {
          headersArrived200: first.status === 200,
          bodyReadFailed: bodyError !== null,
          secondCallSignedFresh: state.signCalls === 2,
          twoDistinctPayloads:
            state.presented.length === 2 && state.presented[0] !== state.presented[1],
        },
        fixedAssertions: {
          headersArrived200: first.status === 200,
          bodyReadFailed: bodyError !== null,
          secondDelivered: second.status === 200,
          oneSignatureOnly: state.signCalls === 1,
          rePresentedSamePayload:
            state.presented.length === 2 && state.presented[0] === state.presented[1],
        },
      };
    },
  );

  // Finding G: local expiry vs on-chain validBefore under clock skew.
  await scenario(
    "CLOCK_SKEW_SIGNS_FRESH_WHILE_OLD_AUTH_VALID_ON_CHAIN",
    "Finding: signing fresh after reconcile(unsettled) uses local expiry, so a client clock ahead of chain time leaves the old authorization valid on chain",
    async () => {
      async function runWithSkew(skewSeconds: number) {
        const state = freshState();
        const start = 1_700_000_000_000;
        const scheme = makeScheme(state, { reconcile: () => "unsettled" });
        let paidCount = 0;
        const transport = makeTransport(async (rec) => {
          if (!rec.paymentId) return initial402();
          state.presented.push(rec.paymentId);
          paidCount += 1;
          if (paidCount === 1) return new Response(null, { status: 502 });
          return jsonResponse(200, { ok: true });
        });
        const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
        let localNowAfter = 0;
        await withFakeClock(start, async (setNow) => {
          await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
          localNowAfter = start + WINDOW_SECONDS * 1000 + 16_000;
          setNow(localNowAfter);
          await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
        });
        const oldPayload = state.payloads[0];
        const validBefore = Number(oldPayload.payload.authorization.validBefore);
        const chainNowSec = Math.floor((localNowAfter - skewSeconds * 1000) / 1000);
        const secondsOldAuthStillValidOnChain = validBefore - chainNowSec;
        return {
          skewSeconds,
          signCalls: state.signCalls,
          presented: state.presented,
          oldValidBefore: validBefore,
          chainNowSec,
          secondsOldAuthStillValidOnChain,
        };
      }
      const skewed = await runWithSkew(60);
      const aligned = await runWithSkew(0);
      return {
        observed: { skewed60: skewed, aligned0: aligned },
        assertions: {
          skewedSignedFresh: skewed.signCalls === 2,
          oldAuthStillValidOnChainUnderSkew: skewed.secondsOldAuthStillValidOnChain > 0,
          alignedDoesNotSignWhileValid: aligned.secondsOldAuthStillValidOnChain <= 0,
          alignedSignedFresh: aligned.signCalls === 2,
        },
        advisory:
          "Scheme-level timing: available chain time vs local expiry is not changed by the wrapper patch.",
        fixedAssertions: {
          skewedSignedFresh: skewed.signCalls === 2,
          oldAuthStillValidOnChainUnderSkew: skewed.secondsOldAuthStillValidOnChain > 0,
          alignedDoesNotSignWhileValid: aligned.secondsOldAuthStillValidOnChain <= 0,
          alignedSignedFresh: aligned.signCalls === 2,
        },
      };
    },
  );

  // Finding H: v1 payloads are never held.
  await scenario(
    "V1_PAYLOAD_NOT_HELD",
    "Finding: x402 v1 payloads carry no accepted.maxTimeoutSeconds, so hold() returns early and retries sign fresh",
    async () => {
      const state = freshState();
      const scheme = makeScheme(state, { x402Version: 1 });
      const v1Required = {
        x402Version: 1,
        error: "payment required",
        accepts: [
          {
            scheme: "exact",
            network: "base-sepolia",
            maxAmountRequired: "1000",
            resource: "https://api.example.com/paid",
            description: "v1 paid test resource",
            mimeType: "application/json",
            payTo: PAY_TO,
            maxTimeoutSeconds: WINDOW_SECONDS,
            asset: ASSET,
            extra: {},
          },
        ],
      };
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) {
          return jsonResponse(402, v1Required);
        }
        state.presented.push(rec.paymentId);
        if (state.presented.length === 1) return new Response(null, { status: 502 });
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme, true));
      const first = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      const second = await wrapped(RESOURCE_URL, { method: "POST", body: "same-body" });
      return {
        observed: {
          firstStatus: first.status,
          secondStatus: second.status,
          signCalls: state.signCalls,
          presented: state.presented,
          paymentHeaders: transport.calls.filter((c: any) => c.header).map((c: any) => c.header),
          reconcileCalls: state.reconcile.length,
        },
        assertions: {
          first502: first.status === 502,
          secondDelivered: second.status === 200,
          v1SignsAgain: state.signCalls === 2,
          noHoldOrReconcile: state.reconcile.length === 0 && state.presented[0] !== state.presented[1],
          usedXPaymentHeader:
            transport.calls.some((c: any) => c.header === "X-PAYMENT"),
        },
        fixedAssertions: {
          first502: first.status === 502,
          secondDelivered: second.status === 200,
          oneSignatureForV1: state.signCalls === 1,
          rePresentedSameV1Payload:
            state.presented.length === 2 && state.presented[0] === state.presented[1],
          usedXPaymentHeader:
            transport.calls.some((c: any) => c.header === "X-PAYMENT"),
        },
      };
    },
  );

  // Finding I: the 1000-entry cap silently evicts a live hold.
  await scenario(
    "CAP_EVICTS_LIVE_HOLD",
    "Finding: reaching MAX_HELD_PAYMENTS evicts the oldest live hold, so its retry signs fresh inside the window",
    async () => {
      const state = freshState();
      const start = 1_700_000_000_000;
      const scheme = makeScheme(state);
      let allowSuccess = false;
      const transport = makeTransport(async (rec) => {
        if (!rec.paymentId) return initial402();
        state.presented.push(rec.paymentId);
        if (!allowSuccess) return new Response(null, { status: 502 });
        return jsonResponse(200, { ok: true });
      });
      const wrapped = wrapFetchWithPayment(transport, makeClient(scheme));
      let signCallsAfterCapacityAttempt: number | null = null;
      let capacityError: any = null;
      let retryPurchasePayloadId: string | null = null;
      let retryStatus = 0;
      await withFakeClock(start, async (setNow) => {
        for (let i = 0; i < 1000; i += 1) {
          const res = await wrapped(`https://api.example.com/item/${i}`, { method: "GET" });
          if (res.status !== 502) throw new Error(`setup item ${i} expected 502, got ${res.status}`);
        }
        // 1001st distinct purchase: current head evicts item/0; a fixed build fails closed before signing.
        try {
          await wrapped("https://api.example.com/item/1000", { method: "GET" });
        } catch (error) {
          capacityError = error;
        }
        signCallsAfterCapacityAttempt = state.signCalls;
        allowSuccess = true;
        setNow(start + 5_000); // still inside maxTimeoutSeconds (600 s)
        const retry = await wrapped("https://api.example.com/item/0", { method: "GET" });
        retryStatus = retry.status;
        retryPurchasePayloadId = state.presented[state.presented.length - 1] ?? null;
      });
      const visiblePayloadsForItem0 = transport.calls
        .filter((c: any) => c.url.endsWith("/item/0") && c.paymentId)
        .map((c: any) => c.paymentId);
      const firstPayloadForItem0 = visiblePayloadsForItem0[0];
      return {
        observed: {
          retryStatus,
          signCalls: state.signCalls,
          signCallsAfterCapacityAttempt,
          capacityErrorName: capacityError?.name ?? null,
          firstPayloadForItem0,
          retryPurchasePayloadId,
          visiblePayloadsForItem0,
          retryAtMsAfterStart: 5_000,
          windowMs: WINDOW_SECONDS * 1000,
        },
        assertions: {
          signed1000Plus101BeforeRetry: signCallsAfterCapacityAttempt === 1001,
          retrySignedFresh: state.signCalls === 1002,
          retryPayloadDiffersFromOriginal:
            firstPayloadForItem0 !== undefined && firstPayloadForItem0 !== retryPurchasePayloadId,
          retryInsideWindowAndSucceeded: retryStatus === 200 && 5_000 < WINDOW_SECONDS * 1000,
          evictionHappenedWhileHoldWasLive: firstPayloadForItem0 === "pay-1",
        },
        fixedAssertions: {
          capacityErrorThrownBeforeSigning:
            capacityError?.name === "PaymentHoldCapacityError" &&
            signCallsAfterCapacityAttempt === 1000,
          oldHoldRetainedAndRePresented:
            visiblePayloadsForItem0.length === 2 &&
            visiblePayloadsForItem0[0] === "pay-1" &&
            visiblePayloadsForItem0[1] === "pay-1",
          retryDelivered: retryStatus === 200,
          noSignatureForRetry: state.signCalls === 1000,
        },
      };
    },
  );

  const totalAssertions = scenarios.reduce(
    (sum, s) => sum + Object.keys(s.assertions ?? {}).length,
    0,
  );
  const passedAssertions = scenarios.reduce(
    (sum, s) =>
      sum + Object.values(s.assertions ?? {}).filter((v) => v === true).length,
    0,
  );

  const report = {
    project: "CoreGuard",
    target: "x402-foundation/x402 PR #4094",
    packages: {
      fetch: `${fetchPackage.name}@${fetchPackage.version}`,
      core: `${corePackage.name}@${corePackage.version}`,
    },
    prHead,
    label,
    profile: expectProfile,
    runtime: process.version,
    surface:
      "wrapFetchWithPayment (PR source) + x402Client/x402HTTPClient/header codecs (@x402/core source); fake transport; fake scheme; no network, no keys, no signer, no settlement",
    scenarioCount: scenarios.length,
    assertionCount: totalAssertions,
    assertionsPassed: passedAssertions,
    allAssertionsPass: totalAssertions === passedAssertions,
    scenarios,
  };

  const text = JSON.stringify(report, null, 2) + "\n";
  if (outPath) {
    await writeFile(resolve(outPath), text, "utf8");
  }
  console.log(
    `X402-PR4094 WIRE CHECK (${label}, expect=${expectProfile}): ${scenarios.length} scenarios, ${passedAssertions}/${totalAssertions} assertions true`,
  );
  for (const s of scenarios) {
    if (s.harnessError) {
      console.log(`${s.id}  HARNESS ERROR  ${s.harnessError}`);
      continue;
    }
    const a = s.assertions ?? {};
    const ok = Object.values(a).every((v) => v === true);
    console.log(`${s.id}  ${ok ? "ALL TRUE" : "PARTIAL"}`);
    for (const [k, v] of Object.entries(a)) {
      console.log(`   ${v ? "T" : "F"}  ${k}`);
    }
  }
  if (!report.allAssertionsPass) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`x402 PR #4094 wire check failed: ${error instanceof Error ? error.stack : error}`);
  process.exitCode = 1;
});
