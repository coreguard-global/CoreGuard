# Milestone 3 — independent review checklist

Short offline checklist for Brennan or another reviewer of the AER-1 Native
Record Bridge (Milestone 3). Synthetic fixtures and test keys only. No
network, account, customer data or CoreGuard service is needed.

## Record first

- [ ] Commit under review: `git rev-parse HEAD` = ________________
- [ ] Node version: `node --version` = ________________
- [ ] Working tree clean and unmodified.

## Run these checks

1. **Frozen attack matrix (one command).**
   `node scripts/aer1-milestone3-attack-matrix.mjs`
   - Expect exit code `0`, 20/20 `PASS` lines and no `FAIL` lines.
   - Exact final summary line:
     `ATTACK MATRIX: PASS (20/20 cases, 0 failures)`
   - Save the full stdout. It is deterministic and contains no temporary paths.

2. **Cold verifier in the reproduction bundle.**
   In `interop/aer1-native-record-bridge/bundle/` run `node verify.mjs pack \
   --trust-anchor anchor/trust-anchor.json --trust-anchor-pin <pin from expectations.json> \
   --expected-manifest-sha256 <pin from expectations.json> --now 2026-12-29T00:30:00Z`.
   - Expect exit code `0` and outcome
     `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`.
   - Every check line starts with `[PASS]`; no `[FAIL]` line.
   - Record the exact `AXES`, `TRUSTED TIME`, `REPLAY` and `OUTCOME` lines.

3. **Byte-for-byte reproduction and recorded replay refusal.**
   `node scripts/aer1-milestone3-repro.mjs --check`
   - Expect exit code `0`, `"ok": true`, `"problems": []`, and
     `"verified_outcome": "NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)"`.
   - Expect `"replay_exit_code": 2` and `"replay_outcome": "REJECTED: decision already consumed (replay); one decision covers one execution"`.
   - Confirm `interop/aer1-native-record-bridge/replay-report.json` records
     `REPLAY: CONSUMED`, distinct from the cold report's `REPLAY: NOT_CHECKED`.

4. **Local runtime capture bundle (separate from the synthetic bundle).**
   In `interop/aer1-native-record-bridge/runtime-local-2027-01-02/` run
   `node verify.mjs pack --trust-anchor anchor/trust-anchor.json
   --trust-anchor-pin <pin from expectations.json>
   --expected-manifest-sha256 <pin from expectations.json>
   --now 2027-01-02T13:09:23Z`.
   - Expect exit code `0`, 43 `[PASS]` lines and outcome
     `NATIVE RECORD VERIFIED (TRUSTED TIME UNVERIFIED)`.
   - This bundle uses operator-generated local keys and one real local
     `local_file_sha256` tool call. It does not claim production capture,
     KMS/HSM, independent key trust binding or trusted time.
   - See [`AER1-COREGUARD-COMPLETION-GATE.md`](AER1-COREGUARD-COMPLETION-GATE.md)
     for the ten completion gates (8 checked, 1 partial, 1 open).

5. **CI evidence.**
   Check [AER1-MILESTONE3-CI-EVIDENCE.md](AER1-MILESTONE3-CI-EVIDENCE.md)
   for the exact GitHub run links tied to each commit. Do not claim runs that
   are not listed.

## Confirm the matrix covers

- [ ] Exact bytes: unsealed tamper fails `FILE_HASH_MISMATCH`; resealed tamper
  fails `NATIVE_SIGNATURE_BYTES`.
- [ ] Native decision table: forged decision re-signed by the pinned issuer
  fails `NATIVE_DECISION_TABLE`.
- [ ] Signature attribution: wrong-role key fails `KEY_ROLE_MISMATCH`; revoked
  key fails `KEY_REVOKED`; wrong anchor or manifest pin fails closed.
- [ ] Full tool-call binding: changed nested argument fails
  `OFFER_DECISION_MISMATCH`.
- [ ] Non-executable decisions: `HOLD`, `DECLINE` and `ALLOW_UNVERIFIED`
  produce no chain (`DECISION_NOT_EXECUTABLE`).
- [ ] Replay: consumed set fails `REPLAY`; clean set is `NOT_CONSUMED`; second
  atomic claim is `ALREADY_CONSUMED`.
- [ ] Trusted time: no witness or wrong/expired witness never reaches
  `TRUSTED TIME: VERIFIED`; a valid pinned witness inside the window reaches
  `NATIVE RECORD FULLY VERIFIED`.
- [ ] Committed bundle still verifies cold with the same verifier.
- [ ] Recorded replay run is separate from the no-replay cold run and exits 2
  with `REPLAY: CONSUMED`.
- [ ] Open gaps stay open: the synthetic bundle does not claim genuine
  runtime capture; the separate local runtime capture keeps production capture,
  independent key trust binding and independent external reproduction honest.

## Report template

- Reviewer / date:
- Commit / Node version:
- Attack matrix: `PASS (20/20 cases, 0 failures)` / `FAIL` + exact failing lines
- Cold verifier: exit code ____, exact `OUTCOME:` line ____________________
- Recorded replay run: exit code 2, exact `REPLAY:` line __________________
- Reproduction check: `ok: true` / `ok: false` + exact problems
- Genuine native capture: OPEN / closed by separate genuine runtime run
- Exact output attached: yes / no

## Boundaries

A passing result proves the synthetic record bytes, key possession and one
covered chain. It does not prove the work was correct, the policy was fair, a
trusted clock exists, or that replay state is distributed. No production
authorization service or external audit is claimed. This checklist is not an
endorsement by any third party.
