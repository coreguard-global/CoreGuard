/**
 * SYNTHETIC compatibility adapter demo (no 0XCON production integration).
 * Maps a 0XCON-like retry/re-sign scenario to CoreGuard Payment Assurance input.
 */
export function map0xconScenarioToCase(s) {
  return {
    id: s.id,
    inputs: {
      evaluationTime: s.now,
      authorization: {
        authorizationId: s.authorization.id,
        payer: s.authorization.payer,
        payee: s.authorization.payee,
        asset: s.authorization.asset,
        amount: String(s.authorization.amount),
        validUntil: s.authorization.validUntil,
        status: s.authorization.status || 'ACTIVE'
      },
      retry: {
        authorizationId: s.retry.authorizationId,
        payer: s.retry.payer,
        payee: s.retry.payee,
        asset: s.retry.asset,
        amount: String(s.retry.amount),
        kind: s.retry.kind,
        payloadHash: s.retry.payloadHash,
        freshAuthorization: s.retry.freshAuthorization || undefined
      },
      priorAttempt: s.priorAttempt || {},
      newEvidence: s.newEvidence ?? false,
      resignEvidence: s.resignEvidence
    },
    expected: s.expected
  };
}
