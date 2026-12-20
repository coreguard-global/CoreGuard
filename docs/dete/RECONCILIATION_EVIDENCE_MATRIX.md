# Reconciliation Evidence Matrix (measured in dete-multiprocess.test.mjs)

|subcase | Input | Expected | Observed |
|---|---|---|---|
| Confirmed success | UNKNOWN + evidence + authorizer | RECONCILED | ✅ |
| Missing evidence | UNKNOWN + authorizer only | refuse EVIDENCE_REQUIRED | ✅ |
| Missing authorizer | UNKNOWN + evidence only | refuse | ✅ |
| Wrong identity (unknown op) | ghost op | refuse NO_RESERVATION/NOT_RECONCILABLE | ✅ |
| Duplicate reconciliation | already RECONCILED | refuse (terminal) | ✅ |
| Reconcile EXECUTED op | terminal | refuse | ✅ |
| Reserved-uncertain (crash B/C/D/E) | RESERVED + evidence + authorizer | RECONCILED allowed | ✅ |

UNKNOWN never transitions to EXECUTED in any test; reconciliation records evidence as the outcome string and lands in RECONCILED (auditable), preserving uncertainty history in the chain.
