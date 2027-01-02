# AER-1 Native Record Bridge — independent reproduction bundle

This folder is the package to run from scratch. It uses Node built-ins only: no
CoreGuard account, no service, no network and no import from the repository.

## Contents

- `bundle/pack/` — one native CG-DECIDE/1 decision as exact bytes
  (`native_decision.json`), its detached Ed25519 signature over those bytes,
  the signed AER-1 chain (`offer`, `acceptance`, `execution`, `handover`), the
  scope note and the manifest with SHA-256 and byte length for every pack file.
- `bundle/anchor/trust-anchor.json` — external trust anchor with the pinned
  `issuer` and `executor` keys. It sits outside `bundle/pack/`.
- `bundle/expectations.json` — reviewer sheet: pins, evaluation time and the
  expected outcome.
- `bundle/verify.mjs` — self-contained cold verifier; the same file that built
  this report.
- `README.md`, `runtime-report.json` / `runtime-report.md`, `runtime-request.json` —
  a separate recorded local runtime capture run (operator-generated local keys,
  one real local `local_file_sha256` tool call, single-use claim before
  execution). It passed the cold verifier with 43 checks and outcome
  `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`. Its report keeps local
  runtime capture PASS separate from production capture OPEN, issuer key
  independent trust binding PARTIAL, independent reproduction PENDING and
  trusted time UNVERIFIED.
- `replay/consumed-decisions.json`, `replay-report.json` / `replay-report.md` —
  a separate recorded cold run that passes a verifier-owned consumed set and
  shows the replay refusal (exit 2, `REPLAY: CONSUMED`). It is distinct from
  the no-replay cold run in `report.json`.

## Run the cold verifier

Open a terminal in `bundle/`, then run:

```text
node verify.mjs pack \
  --trust-anchor anchor/trust-anchor.json \
  --trust-anchor-pin sha256:ce832a49abc1cb292eee6d4639f818938f421837af72e09994d792573a54f3dd \
  --expected-manifest-sha256 sha256:defdd4386436264a0cc15f273fbb4ff3ebd6cee1e9aefd464b58c0d856946884 \
  --now 2026-12-29T00:30:00Z
```

Expected exit code `0` and outcome:

```text
OUTCOME: NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)
```

The run prints `AXES: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED`,
`TRUSTED TIME: UNVERIFIED` and `REPLAY: NOT_CHECKED` (no consumed-decision set
was supplied in this run). Every check line starts with `[PASS]`.

## Recorded replay refusal run

This is a separate run from the cold report above. It supplies the committed
consumed set `replay/consumed-decisions.json`:

```text
node verify.mjs pack \
  --trust-anchor anchor/trust-anchor.json \
  --trust-anchor-pin <pin from expectations.json> \
  --expected-manifest-sha256 <pin from expectations.json> \
  --now 2026-12-29T00:30:00Z \
  --seen-decisions ../../replay/consumed-decisions.json
```

Expected exit code `2` and exact key lines recorded in `replay-report.json`:
- `[FAIL] decision record is not already consumed: decision id, nonce or record hash appears in the verifier-owned consumed set`
- `AXES: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED`
- `TRUSTED TIME: UNVERIFIED`
- `REPLAY: CONSUMED — decision id, nonce or record hash appears in the verifier-owned consumed set`
- `OUTCOME: REJECTED: decision already consumed (replay); one decision covers one execution`

Run `node scripts/aer1-milestone3-repro.mjs --check` to verify both recorded
reports and all bundle bytes reproduce.

## What to try to break

- Change one byte in `bundle/pack/native_decision.json`. The manifest check
  fails, and even if you reseal the manifest the signature over the exact byte
  hash fails.
- Edit the decision so it disagrees with the CG-DECIDE/1 table and re-sign it
  with the pinned issuer key. The verifier still fails because it recomputes
  the table from outcome and policy.
- Change a nested argument in `execution.json` and re-sign it. The verifier
  rejects the chain because the full tool-call arguments no longer match the
  native decision.
- Supply a consumed-decision set that names this decision id or nonce. The
  verifier rejects it as a replay.
- Run without a witness and confirm trusted time stays `UNVERIFIED`. Supply a
  witness signed by a pinned key inside the authorization window to reach
  `NATIVE RECORD FULLY VERIFIED`.

## Independent review checklist and frozen attack matrix

Use [`docs/AER1-MILESTONE3-REVIEW-CHECKLIST.md`](../../docs/AER1-MILESTONE3-REVIEW-CHECKLIST.md)
for the short review steps. One command runs the frozen offline attack matrix
(20 deterministic cases, pass/fail exit code, exact output):

```text
node scripts/aer1-milestone3-attack-matrix.mjs
```

Expected final summary line:
`ATTACK MATRIX: PASS (20/20 cases, 0 failures)`.

## Boundaries

The synthetic package under `bundle/` uses synthetic inputs and test keys only.
No customer data, no payment, no production authorization service. Verification
covers these records only; it does not prove or prevent effects in external
execution systems. The synthetic bundle does not claim genuine runtime capture:
it computes the decision through the real CG-DECIDE/1 function, but its inputs
and keys are synthetic. A separate local runtime capture run is recorded under
`runtime-local-2027-01-02/`; it uses operator-generated local keys and one real
local tool call, and it keeps production runtime capture OPEN, key trust binding
PARTIAL and independent external reproduction PENDING. Independent
external reproduction by Brennan or another reviewer has not happened yet. Signature attribution proves possession of the pinned
key, not who operated it. Trusted time is unverified without an independent
witness; plain timestamps are consistency checks only. Replay checking is a
local claim or verifier-owned set, not distributed consensus. A passing run
proves exact bytes, key possession and one covered chain; it does not prove the
work was correct or the policy was fair. No external audit or endorsement by any
third party is claimed.
