# 0XCON Compatibility Demo (synthetic, no integration)

**Purpose:** show how a 0XCON-like retry/re-sign scenario can be mapped to CoreGuard Payment Assurance and evaluated fail-closed.

**What this is:** synthetic adapter demo + reproducible run.  
**What this is NOT:** a 0XCON integration, production connector, custody/signing/settlement system, or proof of compatibility.

## Run
```bash
node examples/x402-0xcon-compat-demo/run-demo.mjs
```

## Scenarios
- unknown outcome (status says failed, no money-side evidence) -> `HOLD`
- not-landed-proven after coverage + fresh authorization + structured new evidence -> `ALLOW_RETRY_WITH_FRESH_AUTHORIZATION` (policy input only)
- settled-confirmed (ghost failure) -> `DENY`

## PoC acceptance criteria (for a real compatibility review)
A real (separate, written) PoC should pre-agree:
1. Input mapping: 0XCON fields -> CoreGuard schema (payer/payee/asset/amount/auth/validity/retry payload/outcome evidence).
2. Evidence source: which money-side evidence is authoritative and how it is observed/signed.
3. Determinism: same inputs => same decision + receipt digest.
4. Fail-closed: unknown/ambiguous/conflicting/missing evidence => HOLD.
5. Safety: no amount/payee/intent drift; expired/revoked auth denied; duplicate/no-new-evidence blocked.
6. Outputs: decision, reason code, engine verdict, receipt digest, replay/idempotency result.
7. Boundaries: no live funds, no production mutation, no settlement guarantee. `VERIFIED != SAFE`.

## Commercial next step (template)
Limited written PoC only (scope, acceptance criteria, timeline, responsibilities, price, IP). No production integration/SLA/custody/settlement guarantee by this demo.
