# AER-1 Native Record Bridge — recorded replay refusal run

- Result: **PASS (replay rejected)**
- Purpose: Separate recorded cold verification run that supplies a verifier-owned consumed-decision set. It is not the no-replay cold report.json run.
- Consumed set file: `replay/consumed-decisions.json` (SHA-256 `sha256:9e4a3dcc993d9403cef60732c082722253f0f05dd68626cc7b0ef64dcf127918`)
- Exit code: 2
- Outcome: `REJECTED: decision already consumed (replay); one decision covers one execution`
- Replay: `CONSUMED — decision id, nonce or record hash appears in the verifier-owned consumed set`
- Axes: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED
- Trusted time: UNVERIFIED

## Exact key output lines

    [FAIL] decision record is not already consumed: decision id, nonce or record hash appears in the verifier-owned consumed set
    AXES: Binding=VERIFIED, Attribution=VERIFIED, Temporal=UNVERIFIED
    TRUSTED TIME: UNVERIFIED
    REPLAY: CONSUMED — decision id, nonce or record hash appears in the verifier-owned consumed set
    OUTCOME: REJECTED: decision already consumed (replay); one decision covers one execution
