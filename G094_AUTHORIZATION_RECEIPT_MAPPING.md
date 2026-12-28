# G094 - Authorization / Execution / Receipt Mapping (Draft - code-confirmed baseline)

## Principle
Authorization decision, execution lifecycle, AER-1 structural verification, and id/anchor/provenance are independent dimensions. Do not map authorization into AER-1 `verification_status`.

## A. CoreGuard authorization decision (current runtime families)
- ALLOW
- REQUIRE_REVIEW / HOLD (where used by policy flow)
- DENY
- UNVERIFIABLE / UNKNOWN (evidence insufficient; fail-closed)

(Exact enum names must be confirmed against source for each surface; control-plane/prod lifecycle uses explicit status enums.)

## B. Execution lifecycle (prod v2 / recovery model)
- NOT_EXECUTED / NOT_DISPATCHED
- EXECUTION_PENDING / DISPATCH_PENDING / DISPATCHED
- DISPATCHED_UNKNOWN
- EXTERNAL_SUCCESS_CONFIRMED
- EXTERNAL_FAILURE_CONFIRMED
- RECONCILIATION_REQUIRED / MANUAL_REVIEW_REQUIRED (design target)

## C. AER-1 structural verification
- pass
- verification failed
- rejected: <reason>

## D. AER-1 id verdict
- matched / resolved / mismatched / unverified / absent

## E. AER-1 anchor outcome
- absent / not checked / verified / verification failed / rejected: unresolvable record

## F. AER-1 provenance
- EXECUTED BY [recording system]
- OBSERVED VIA GATEWAY
- LOGGED BY AGENT

## Non-claims
- A valid AER-1 receipt does not prove CoreGuard authorization, external business truth, or successful settlement.
- DISPATCHED_UNKNOWN is not success and not failure.
