/**
 * CGCP Production Track — schema (PROPOSED/BUILT as code, NOT a deployed managed service).
 *
 * M1: transactional schema for agents, policies, policy_versions, approvals,
 * executions, verifications, revocations, audit_entries, tenants, identities, api_keys.
 *
 * SQLite dialect is used for deterministic local tests (node:sqlite). DDL is kept
 * Postgres-compatible where practical; a Postgres adapter is an integration target.
 */

export const SCHEMA_VERSION_V1 = "cgcp-prod/1";
export const SCHEMA_VERSION_V2 = "cgcp-prod/2";
export const SCHEMA_VERSION_V3 = "cgcp-prod/3";
export const PROD_SCHEMA_VERSION = SCHEMA_VERSION_V3;
export const SUPPORTED_SCHEMA_VERSIONS = Object.freeze([SCHEMA_VERSION_V1, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3]);

export const SQLITE_DDL = [
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE TABLE IF NOT EXISTS identities (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    kind TEXT NOT NULL, -- human|service|agent-runtime
    subject TEXT,
    email TEXT,
    name TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    roles TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    identity_id TEXT,
    key_hash TEXT NOT NULL,
    prefix TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    rotated_from TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    status TEXT NOT NULL,
    policy_id TEXT,
    name TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revoked_at TEXT,
    revocation_reason TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS policies (
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS policy_versions (
    tenant_id TEXT NOT NULL,
    policy_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    spec TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (tenant_id, policy_id, version),
    FOREIGN KEY (tenant_id, policy_id) REFERENCES policies(tenant_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS approvals (
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT,
    policy_id TEXT,
    status TEXT NOT NULL,
    merchant TEXT,
    address TEXT,
    amount_minor TEXT,
    currency TEXT,
    requested_by TEXT,
    decided_by TEXT,
    reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    hash TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS executions (
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT,
    policy_id TEXT,
    approval_id TEXT,
    merchant TEXT,
    address TEXT,
    amount_minor TEXT NOT NULL,
    currency TEXT,
    receipt_id TEXT,
    verdict TEXT,
    order_ref TEXT,
    created_at TEXT NOT NULL,
    hash TEXT,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS verifications (
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    execution_id TEXT,
    receipt_id TEXT,
    verdict TEXT,
    source TEXT,
    created_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS revocations (
    tenant_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    reason TEXT,
    created_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, target_type, target_id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS audit_entries (
    tenant_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    at TEXT NOT NULL,
    detail TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL,
    actor TEXT,
    request_id TEXT,
    source TEXT,
    PRIMARY KEY (tenant_id, seq),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS idempotency_keys (
    tenant_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, scope, key),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_agents_tenant_status ON agents(tenant_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_executions_tenant_agent_at ON executions(tenant_id, agent_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_tenant_hash ON audit_entries(tenant_id, hash)`,
];

export const SQLITE_V2_DDL = [
  `CREATE TABLE IF NOT EXISTS cg_operation (
    tenant_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING','COMMITTED','ABORTED_FINAL')),
    payload_digest TEXT NOT NULL,
    current_attempt_id TEXT,
    authorization_ref TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, op_id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE TABLE IF NOT EXISTS cg_operation_attempt (
    tenant_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('PENDING','COMMITTED','ABORTED','REJECTED')),
    payload_digest TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, attempt_id),
    UNIQUE (tenant_id, op_id, attempt_id),
    FOREIGN KEY (tenant_id, op_id) REFERENCES cg_operation(tenant_id, op_id)
  )`,
  `CREATE TABLE IF NOT EXISTS cg_outbox (
    tenant_id TEXT NOT NULL,
    outbox_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('NOT_DISPATCHED','DISPATCH_PENDING','DISPATCHED_UNKNOWN','EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED')),
    executor_ref TEXT,
    last_error TEXT,
    provider_profile TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, outbox_id),
    UNIQUE (tenant_id, op_id),
    UNIQUE (tenant_id, outbox_id, op_id, attempt_id),
    FOREIGN KEY (tenant_id, op_id) REFERENCES cg_operation(tenant_id, op_id),
    FOREIGN KEY (tenant_id, attempt_id) REFERENCES cg_operation_attempt(tenant_id, attempt_id),
    FOREIGN KEY (tenant_id, op_id, attempt_id) REFERENCES cg_operation_attempt(tenant_id, op_id, attempt_id)
  )`,
  `CREATE TABLE IF NOT EXISTS cg_outcome_evidence (
    tenant_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    outbox_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    source TEXT NOT NULL,
    provider_profile TEXT,
    lookup_result_json TEXT,
    observed_status TEXT NOT NULL,
    confidence TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, evidence_id),
    FOREIGN KEY (tenant_id, outbox_id) REFERENCES cg_outbox(tenant_id, outbox_id),
    FOREIGN KEY (tenant_id, outbox_id, op_id, attempt_id) REFERENCES cg_outbox(tenant_id, outbox_id, op_id, attempt_id)
  )`,
  `CREATE TABLE IF NOT EXISTS cg_recovery_audit (
    tenant_id TEXT NOT NULL,
    recovery_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    outbox_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    previous_state TEXT NOT NULL,
    lookup_result_json TEXT,
    receiver_mode TEXT,
    resulting_state TEXT NOT NULL,
    recovery_decision TEXT NOT NULL,
    reason TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, recovery_id),
    FOREIGN KEY (tenant_id, outbox_id) REFERENCES cg_outbox(tenant_id, outbox_id),
    FOREIGN KEY (tenant_id, outbox_id, op_id, attempt_id) REFERENCES cg_outbox(tenant_id, outbox_id, op_id, attempt_id)
  )`,
  `CREATE TABLE IF NOT EXISTS cg_provider_capability (
    tenant_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    declared_mode TEXT NOT NULL CHECK (declared_mode IN ('A','B','C')),
    supports_idempotency_declared INTEGER NOT NULL DEFAULT 0,
    supports_lookup_declared INTEGER NOT NULL DEFAULT 0,
    verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
    config_ref TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, provider_id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cg_operation_tenant_status ON cg_operation(tenant_id, status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_attempt_op ON cg_operation_attempt(tenant_id, op_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_outbox_status ON cg_outbox(tenant_id, status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_evidence_op ON cg_outcome_evidence(tenant_id, op_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_recovery_op ON cg_recovery_audit(tenant_id, op_id, created_at)`
];

export const SQLITE_V3_EVIDENCE_DDL = [
  `CREATE TABLE IF NOT EXISTS cg_evidence_replay (
    tenant_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    provider_event_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,
    outbox_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED')),
    lifecycle_target_kind TEXT NOT NULL CHECK (lifecycle_target_kind IN ('outbox','attempt','operation')),
    lifecycle_target_id TEXT NOT NULL,
    lifecycle_target_status TEXT NOT NULL CHECK (lifecycle_target_status IN ('COMMITTED','EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED')),
    verification_status TEXT NOT NULL CHECK (verification_status = 'VERIFIED'),
    verification_key_id TEXT NOT NULL,
    verification_algorithm TEXT NOT NULL CHECK (verification_algorithm IN ('ed25519')),
    observed_at TEXT NOT NULL,
    accepted_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, provider_id, provider_event_id),
    FOREIGN KEY (tenant_id, operation_id) REFERENCES cg_operation(tenant_id, op_id),
    FOREIGN KEY (tenant_id, attempt_id) REFERENCES cg_operation_attempt(tenant_id, attempt_id),
    FOREIGN KEY (tenant_id, outbox_id) REFERENCES cg_outbox(tenant_id, outbox_id),
    FOREIGN KEY (tenant_id, outbox_id, operation_id, attempt_id) REFERENCES cg_outbox(tenant_id, outbox_id, op_id, attempt_id),
    CHECK (
      (lifecycle_target_kind = 'outbox' AND lifecycle_target_id = outbox_id AND lifecycle_target_status IN ('EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED') AND outcome = lifecycle_target_status)
      OR
      (lifecycle_target_kind = 'attempt' AND lifecycle_target_id = attempt_id AND lifecycle_target_status = 'COMMITTED' AND outcome = 'EXTERNAL_SUCCESS_CONFIRMED')
      OR
      (lifecycle_target_kind = 'operation' AND lifecycle_target_id = operation_id AND lifecycle_target_status = 'COMMITTED' AND outcome = 'EXTERNAL_SUCCESS_CONFIRMED')
    )
  )`,
  `CREATE TABLE IF NOT EXISTS cg_evidence_verification_log (
    tenant_id TEXT NOT NULL,
    log_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('ACCEPTED','DUPLICATE','DUPLICATE_CONFLICT','REJECTED_INVALID_EVIDENCE','REJECTED_IDENTITY_MISMATCH','REJECTED_LIFECYCLE','REJECTED_EXPLICIT_ABORT_CONFLICT','REJECTED_STORAGE_ERROR')),
    provider_id TEXT,
    provider_event_id TEXT,
    evidence_id TEXT,
    operation_id TEXT,
    attempt_id TEXT,
    outbox_id TEXT,
    payload_digest TEXT,
    outcome TEXT CHECK (outcome IN ('EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED') OR outcome IS NULL),
    verification_status TEXT NOT NULL CHECK (verification_status IN ('VERIFIED','INVALID_SIGNATURE','DIGEST_MISMATCH','IDENTITY_MISMATCH','UNTRUSTED_KEY','REVOKED_KEY','REPLAYED_EVIDENCE','STALE_EVIDENCE','INVALID_OUTCOME','MISSING_REQUIRED_FIELD','UNSUPPORTED_CONTRACT','UNKNOWN','DUPLICATE_CONFLICT','DUPLICATE_REJECTED','INVALID_IDENTITY','INVALID_TRANSITION','BUSY_RETRYABLE','STORAGE_FAILURE','INTEGRITY_FAILURE')),
    result_code TEXT NOT NULL,
    reason TEXT,
    key_id TEXT,
    created_at TEXT NOT NULL,
    metadata TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (tenant_id, log_id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_cg_evidence_replay_outbox ON cg_evidence_replay(tenant_id, outbox_id, accepted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_evidence_replay_operation ON cg_evidence_replay(tenant_id, operation_id, accepted_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_evidence_log_event ON cg_evidence_verification_log(tenant_id, provider_id, provider_event_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_cg_evidence_log_status ON cg_evidence_verification_log(tenant_id, verification_status, created_at)`
];

export const SQLITE_DDL_ALL = [...SQLITE_DDL, ...SQLITE_V2_DDL, ...SQLITE_V3_EVIDENCE_DDL];

export const POSTGRES_DDL_NOTES = `
Postgres adaptation notes (NOT_BUILT as deployed service in this repo run):
- TEXT timestamps can be TIMESTAMPTZ; keep ISO-8601 for parity.
- JSON metadata/spec/detail columns can be JSONB.
- Add row-level security or strict tenant_id predicates in every query.
- Use SERIAL/BIGSERIAL or identity for audit seq generation under tx.
- Add foreign keys and unique constraints mirroring SQLite DDL.
- Use advisory locks or SELECT ... FOR UPDATE for commit-time spend checks.
`.trim();
