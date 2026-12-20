# Crash-Injection Matrix (deterministic, measured)

Executor crashes at named points; process replaced by fresh openLedger on same file.

| Point | Durable state after restart | Effects run | Retry behavior | Scanner class |
|---|---|---|---|---|
| A before reservation | (none) | 0 | free to reserve | absent |
| B after reservation | RESERVED | 0 | DUPLICATE refused | unknown (uncertain) |
| C before effect | RESERVED | 0 | DUPLICATE refused | unknown |
| D after effect | RESERVED (+effect happened) | 1 | DUPLICATE refused | unknown |
| E before outcome | RESERVED (+effect) | 1 | DUPLICATE refused | unknown |
| F after outcome | EXECUTED | 1 | terminal | confirmed_executed |

Reconciliation (evidence+authorizer) moves UNKNOWN/RESERVED-uncertain → RECONCILED only. No point permits a second effect. Corruption cases: bit-flip → chainOk=false; truncated tail → parseErrors>0, chainOk=false (both named, covered by tests).
