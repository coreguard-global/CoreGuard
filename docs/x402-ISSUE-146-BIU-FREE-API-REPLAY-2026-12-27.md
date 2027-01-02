# CoreGuard issue #146 - BIU free API historical replay (2026-12-27)

**Target:** [coreguard-global/CoreGuard#146](https://github.com/coreguard-global/CoreGuard/issues/146) (comment [8113938499](https://github.com/coreguard-global/CoreGuard/issues/146#issuecomment-8113938499))
**Date:** 2026-12-27
**Boundary:** one third-party free read-only check requested by its maintainer; no wallet, signature, registration or new payment; no CoreGuard service, partnership or endorsement claimed. `VERIFIED != SAFE`.

**Endpoint migration (2026-12-31):** BIU is retiring the legacy host
`api.444.loc.cc` on 2027-01-05 ([notice](https://github.com/coreguard-global/CoreGuard/issues/146#issuecomment-8216737908)).
The runner now targets `https://api.usebiu.com/v1/x402/verify`. Section 1 keeps
the 2026-12-27 run against the legacy host as a dated measurement; section 5
records a fresh run against the new host.

## 1. What was run

biubrave (maintainer of BIU) asked on issue #146 for two serial free POST
checks against `https://api.444.loc.cc/v1/x402/verify` (the legacy host at the
time) on a Base Sepolia
historical fixture: expected amount "1000" then "1001" atomic USDC, same
transaction, payer, payTo and authorization nonce. Only the amount changes.

Both calls were made from the agent shell on 2026-12-27 between
12:13:41Z and 12:13:44Z, serial, no retry:

| Case | Expected | HTTP | Verdict | Bound by | Server checkedAt (UTC) |
|---|---|---|---|---|---|
| exact amount `1000` | settled | 200 | `settled` | `authorization` | `2026-12-27T12:13:42.297Z` |
| amount plus one `1001` | rejected | 200 | `rejected` | (not present) | `2026-12-27T12:13:44.045Z` |

Both envelopes: `ok:true`, `schema:"biu-x402-settlement/v1"`, `readOnly:true`,
`fundsMoved:false`, `stored:false`.

- **1000 response:** reason "Finalized Circle USDC transfer matches the expected
  payment."; evidence: transaction `0x6bfdb4197b545999a38e90e02370c69d85d351f2e6fb558a0cc9a4e3c7336eec`,
  blockNumber `76304540`, blockHash `0x908a847a45bc1a8e3ac3c39ab28f9d434fbda37c3a4a04fc4d9874047adf9c9b`,
  blockTimestamp `1798182776`, token `0x036cbd53842c5426634e7929541ec2318f3dcf7e`,
  from `0x5c2ff2126359b7acdd73b49b744508d4672875af`, to
  `0x000000000000000000000000000000000000dead`, amount `1000`, logIndex
  `0x25`, finalizedHeight `77253913`, providers `sepolia.base.org` and
  `base-sepolia-rpc.publicnode.com`.
- **1001 response:** reason "Transferred 1000 units, less than the expected
  1001."; no `evidence` block in the rejected payload.

Raw responses, request objects and SHA-256 of the raw response bytes are saved
in `evidence/x402-free-api-replay-2026-12-27.json`.

A second run through the committed runner (`node scripts/x402-free-api-replay.mjs`)
at 12:22:34Z exited 0 with both cases `matched:true`: HTTP 200,
`settled` / `authorization` for `1000` (server `checkedAt`
`2026-12-27T12:22:34.418Z`, cf-ray `a7084a9e488972dd-SEA`), and `rejected`
for `1001` (server `checkedAt` `2026-12-27T12:22:34.708Z`, cf-ray
`a7084aa15a3972dd-SEA`). The runner output lines and their SHA-256 are saved
under `runnerRun` in the same evidence file. Two serial calls per run, no
retry; the endpoint is third-party and may change or disappear.

## 2. CoreGuard cross-check of the returned evidence

`crossCheckExternalVerifierResponse` (new, pure, offline) validates the BIU
envelope, then re-derives a receipt from the evidence the response returned and
runs CoreGuard's existing pure `verifyEvmSettlementReceipt` / ERC-20 Transfer
log decoder against the request:

- **1000:** `AGREES_SETTLED`. Pure verifier: `VERIFIED`; payer
  `0x5c2ff2...75af` from the Transfer log, amount `1000`, token matches the log
  contract, finality depth `77253913 - 76304540 + 1 = 949374` blocks
  (minimum 12), zero issues.
- **1001:** `AGREES_REJECTED` with `rederived:false`, because the rejected
  payload carried no evidence block. Feeding the same positive evidence with
  expected amount `1001` makes CoreGuard's pure verifier answer `UNVERIFIED`
  with `TRANSFER_AMOUNT_MISMATCH`, so the negative direction is pinned too.
- **What this does not prove:** the evidence is what the external verifier
  returned. CoreGuard did not re-read Base Sepolia; no block hash or log was
  fetched independently. `licensesFreshPayment` is `false` in every outcome.
  The cross-check is a consistency result between an external verdict and its
  own returned evidence, not settlement confirmation.

## 3. Added files

- `packages/agent-commerce/x402-external-verifier.mjs` - `CG-X402-EXT/1` pure
  envelope validator and cross-check against `verifyEvmSettlementReceipt`.
  `verifyEvmSettlementReceipt` itself stays pure and unchanged; network
  observation stays a separate step, as biubrave suggested.
- `scripts/x402-free-api-replay.mjs` - explicit live runner: exactly two serial
  free checks against `https://api.usebiu.com/v1/x402/verify`, no retry, exit 0
  only when both expected verdicts and the cross-check agree. It is not part of
  `npm test` and must stay out of `bash` fences because the docs-node contract
  executes those.
- `evidence/x402-free-api-replay-2026-12-27.json` - recorded responses and
  request objects for the run above (legacy host).
- `evidence/x402-free-api-replay-2026-12-31.json` - recorded runner output and
  summary for the run against the new host.
- `evidence/x402-biu-frozen-rejection-2027-01-01.json` - exact 1006-byte frozen
  rejection response from issue #146 comment 8297039680 (recovered from the
  API body) plus expected assertions.
- `test/integrations/x402-external-verifier.test.mjs` - offline tests using the
  recorded responses, negative envelope/evidence mutations, and a mock fetcher
  for the runner.

## 4. Reproduce offline

    node --test test/integrations/x402-external-verifier.test.mjs

Offline replay against the recorded evidence (no network):

    node --input-type=module -e "import { readFileSync } from 'node:fs'; import { crossCheckExternalVerifierResponse } from './packages/agent-commerce/x402-external-verifier.mjs'; const r = JSON.parse(readFileSync('evidence/x402-free-api-replay-2026-12-27.json','utf8')); for (const o of r.observations) { const c = crossCheckExternalVerifierResponse({ request: r.requests[o.case === 'exact-amount' ? 'exactAmount' : 'amountPlusOne'], response: o.response }); console.log(o.case, '->', c.verdict, '| external:', c.externalVerdict, '| cross:', c.crossVerdict, '| freshPayment:', c.licensesFreshPayment); }"

Live run (explicit only; two free checks, not executed by CI):

```text
node scripts/x402-free-api-replay.mjs
```

## 5. Host migration re-check (2026-12-31)

After BIU's retirement notice, the committed runner was pointed at
`https://api.usebiu.com/v1/x402/verify` and run once on 2026-12-31 at
22:42:54Z. It made exactly two serial free POST checks, no retry, and exited 0
with both cases `matched:true`:

| Case | Expected | HTTP | Verdict | Bound by | Server checkedAt (UTC) | cf-ray |
|---|---|---|---|---|---|---|
| exact amount `1000` | settled | 200 | `settled` | `authorization` | `2026-12-31T22:42:54.905Z` | `a72cccd32af32696-SEA` |
| amount plus one `1001` | rejected | 200 | `rejected` | (not present) | `2026-12-31T22:42:55.215Z` | `a72cccd56c812696-SEA` |

Offline cross-check on the returned payloads: `AGREES_SETTLED` for `1000`
(evidence `finalizedHeight` `79169603`, block `76304540`, same token and
transfer log as the 2026-12-27 run) and `AGREES_REJECTED` for `1001` (no
evidence block, `rederived:false`). `licensesFreshPayment` is `false` for both.
The runner output lines and their SHA-256
(`1f116c478586cca7a9f83cea33d96a125389daf98b2df6ea2618c50bdec30461`) are
saved in `evidence/x402-free-api-replay-2026-12-31.json`. Same boundary as
above: third-party endpoint, no wallet, no payment, consistency check only.

## 6. Frozen Base Sepolia rejection fixture (2027-01-01)

biubrave posted a frozen 1006-byte rejection response from the free read-only
BIU API (issue #146 comment
[8297039680](https://github.com/coreguard-global/CoreGuard/issues/146#issuecomment-8297039680),
captured 2027-01-01 at 21:59:16 UTC). The rendered GitHub comment elides the
long base64 string, but the GitHub REST issue-comment body keeps the full
payload; `evidence/x402-biu-frozen-rejection-2027-01-01.json` pins that exact
base64 and its decoded SHA-256
`d24d2a2e9d230c8896937789c5ac18676a1fe39fb8772f9fdce0d8555fb32303`, which
matches the value biubrave pinned.

The response records 1000 atomic units against 1001 expected:
`verdict: rejected`, `reasonCode: amount_mismatch`, `boundBy` absent,
`fundsMoved: false`, `readOnly: true`, `stored: false`; evidence token
`0x036cbd53842c5426634e7929541ec2318f3dcf7e`, from
`0x5c2ff2126359b7acdd73b49b744508d4672875af`, to
`0x000000000000000000000000000000000000dead`, block `76304540`, logIndex
`0x25`, finalizedHeight `79587424`, providers `sepolia.base.org` and
`base-sepolia.gateway.tenderly.co`.

Offline cross-check with the expected token pinned returns
`AGREES_REJECTED`, `rederived: true`, `evidenceSupplied: true`,
`tokenPinned: true`, `crossIssues: [TRANSFER_AMOUNT_MISMATCH]`,
`crossVerdict: UNVERIFIED`, `licensesFreshPayment: false`. This checks
consistency of the returned evidence, not independent chain inclusion,
delivery, an authorization binding, or permission to pay again. Two reported
provider hosts are not proof of independent infrastructure.
