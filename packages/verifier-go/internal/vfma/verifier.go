// Decision engine: loads the Model A bundle and receiver-held
// expectations and evaluates every case, comparing the computed
// decision against the declared expected decision.
package vfma

import (
	"fmt"
	"os"
	"path/filepath"
)

// ---------- data model ----------

type CurrencyMeta struct {
	Exponent int64 `json:"exponent"`
}

type PublicContext struct {
	Currencies map[string]CurrencyMeta `json:"currencies"`
}

type Authority struct {
	Source        string `json:"source"`
	Provenance   string `json:"provenance"`
	StatusSequence int64  `json:"status_sequence"`
	Status        string `json:"status"`
	NotBefore     int64  `json:"not_before"`
	ExpiresAt     int64  `json:"expires_at"`
	ObservedAt    int64  `json:"observed_at"`
	Scope         string `json:"scope"`
	MandateID     string `json:"mandate_id"`
	PreparerID    string `json:"preparer_id"`
}

type Evidence struct {
	SchemaID           string      `json:"schema_id"`
	SchemaVersion      string      `json:"schema_version"`
	RequestID          string      `json:"request_id"`
	Revision           int64       `json:"revision"`
	AmountMinor        int64       `json:"amount_minor"`
	CurrencyCode       string      `json:"currency_code"`
	CurrencyExponent   int64       `json:"currency_exponent"`
	BeneficiaryID      string      `json:"beneficiary_id"`
	PreparerID         string      `json:"preparer_id"`
	PreparationMandate string      `json:"preparation_mandate_id"`
	HandoffMandate     string      `json:"handoff_mandate_id"`
	HandoffID          string      `json:"handoff_id"`
	ReviewRecipientID  string      `json:"review_recipient_id"`
	IssuedAt           int64       `json:"issued_at"`
	NotBefore          int64       `json:"not_before"`
	ExpiresAt          int64       `json:"expires_at"`
	ArtifactDigest     string      `json:"artifact_digest"`
	DigestAlgorithm    string      `json:"digest_algorithm"`
	Artifact           interface{} `json:"artifact"`
	PreparationAuthority interface{} `json:"preparation_authority"`
	HandoffAuthority    interface{} `json:"handoff_authority"`
	Receipt            interface{} `json:"receipt"`
	ClaimedFinancialAuthority interface{} `json:"claimed_financial_authority"`
}

type Case struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Evidence Evidence `json:"evidence"`
	Expected struct {
		Decision string `json:"decision"`
		Reason   string `json:"reason"`
	} `json:"expected"`
}

type Bundle struct {
	Schema     string `json:"schema"`
	SuiteID    string `json:"suiteId"`
	Title      string `json:"title"`
	Synthetic  bool   `json:"synthetic"`
	Status     string `json:"status"`
	Canonicalization string `json:"canonicalization"`
	PublicContext struct {
		Currencies map[string]CurrencyMeta `json:"currencies"`
	} `json:"publicContext"`
	Cases []Case `json:"cases"`
}

type ExpectedAuthority struct {
	MandateID string `json:"mandate_id"`
	PreparerID string `json:"preparer_id"`
	StatusSequence int64 `json:"status_sequence"`
	Scope       string `json:"scope"`
}

type ReceiverExpectations struct {
	Schema string `json:"schema"`
	FixtureRole string `json:"fixtureRole"`
	ReceiverClock struct {
		Source              string `json:"source"`
		EvaluationTime       int64  `json:"evaluationTime"`
		MaxEvidenceAgeSeconds int64 `json:"maxEvidenceAgeSeconds"`
	} `json:"receiverClock"`
	Expected struct {
		RequestID       string `json:"request_id"`
		Revision        int64  `json:"revision"`
		AmountMinor     int64  `json:"amount_minor"`
		CurrencyCode    string `json:"currency_code"`
		CurrencyExponent int64 `json:"currency_exponent"`
		BeneficiaryID   string `json:"beneficiary_id"`
		ReviewRecipientID string `json:"review_recipient_id"`
		PreparerID      string `json:"preparer_id"`
		ArtifactDigest  string `json:"artifact_digest"`
		PreparationMandate string `json:"preparation_mandate_id"`
		HandoffMandate     string `json:"handoff_mandate_id"`
	} `json:"expected"`
	AcceptedAuthoritySources map[string]string `json:"acceptedAuthoritySources"`
	ExpectedAuthorities map[string]ExpectedAuthority `json:"expectedAuthorities"`
	ConsumedReplayDigests []string `json:"consumed_replay_digests"`
}

// ---------- authority checks ----------

func authorityFailure(auth interface{}, kind string, recv *ReceiverExpectations, evaluationTime, maxAge int64) (string, bool) {
	prefix := "PREPARATION"
	other := "handoff"
	if kind == "handoff" {
		prefix = "HANDOFF"
		other = "preparation"
	}
	expectedSource := recv.AcceptedAuthoritySources[kind]
	otherSource := recv.AcceptedAuthoritySources[other]
	expectedAuth := recv.ExpectedAuthorities[kind]
	authObj, ok := auth.(map[string]interface{})
	if !ok {
		return prefix + "_AUTHORITY_MISSING", true
	}
	if src, ok := authObj["source"].(string); ok && src == otherSource {
		return "SOURCE_SUBSTITUTION", true
	}
	if src, _ := authObj["source"].(string); src != expectedSource {
		return "PROVENANCE_UNVERIFIABLE", true
	}
	if _, ok := authObj["provenance"].(string); !ok || authObj["provenance"].(string) == "" {
		return "PROVENANCE_UNVERIFIABLE", true
	}
	seq, ok := authObj["status_sequence"].(int64)
	if !ok || seq != expectedAuth.StatusSequence {
		return prefix + "_AUTHORITY_SEQUENCE_MISMATCH", true
	}
	status, _ := authObj["status"].(string)
	if status != "ACTIVE" {
		if status == "REVOKED" {
			return prefix + "_AUTHORITY_REVOKED", true
		}
		return prefix + "_AUTHORITY_NOT_ACTIVE", true
	}
	notBefore, ok1 := authObj["not_before"].(int64)
	expiresAt, ok2 := authObj["expires_at"].(int64)
	if !ok1 || !ok2 || !(notBefore <= evaluationTime && evaluationTime < expiresAt) {
		return prefix + "_AUTHORITY_EXPIRED", true
	}
	observedAt, ok3 := authObj["observed_at"].(int64)
	if !ok3 || observedAt > evaluationTime {
		return "PROVENANCE_UNVERIFIABLE", true
	}
	if evaluationTime-observedAt > maxAge {
		return prefix + "_AUTHORITY_STALE", true
	}
	scope, _ := authObj["scope"].(string)
	if scope != expectedAuth.Scope {
		return prefix + "_AUTHORITY_OUT_OF_SCOPE", true
	}
	mandateID, _ := authObj["mandate_id"].(string)
	if mandateID != expectedAuth.MandateID {
		return "PREPARATION_MANDATE_MISMATCH", true
	}
	if kind == "preparation" {
		preparerID, _ := authObj["preparer_id"].(string)
		if preparerID != expectedAuth.PreparerID {
			return "PREPARER_MISMATCH", true
		}
	}
	return "", false
}

// ---------- types for evaluation ----------

type Result struct {
	Decision string
	Reason   string
}

func (v *Verifier) hold(reason string) Result {
	return Result{Decision: "HOLD", Reason: reason}
}

func (v *Verifier) evaluateCase(c Case) Result {
	recv := &v.Receiver
	exp := recv.Expected
	ev := c.Evidence
	hold := func(reason string) Result { return Result{Decision: "HOLD", Reason: reason} }

	if recv.Schema != "coreguard.vf-model-a.receiver-expectations/3" {
		return hold("RECEIVER_EXPECTATIONS_INVALID")
	}
	clock := recv.ReceiverClock
	if clock.Source == "" || clock.MaxEvidenceAgeSeconds <= 0 {
		return hold("RECEIVER_CLOCK_INVALID")
	}
	evaluationTime := clock.EvaluationTime
	maxAge := clock.MaxEvidenceAgeSeconds
	if exp.PreparerID == "" || exp.ArtifactDigest == "" {
		return hold("RECEIVER_EXPECTATIONS_INVALID")
	}
	if ev.SchemaID != "CG-VF-MA-EVIDENCE" || ev.SchemaVersion != "0.1" {
		return hold("SCHEMA_INVALID")
	}
	if ev.HandoffID == "" {
		return hold("MISSING_HANDOFF_ID")
	}
	if ev.RequestID == "" || ev.BeneficiaryID == "" || ev.ReviewRecipientID == "" || ev.PreparerID == "" || ev.PreparationMandate == "" || ev.HandoffMandate == "" || ev.CurrencyCode == "" {
		return hold("SCHEMA_INVALID")
	}
	if _, ok := v.Bundle.PublicContext.Currencies[ev.CurrencyCode]; !ok || v.Bundle.PublicContext.Currencies[ev.CurrencyCode].Exponent != ev.CurrencyExponent {
		return hold("CURRENCY_METADATA_MISMATCH")
	}
	if ev.IssuedAt > evaluationTime || !(ev.NotBefore <= evaluationTime && evaluationTime < ev.ExpiresAt) {
		return hold("TEMPORAL_UNVERIFIABLE")
	}
	if evaluationTime-ev.IssuedAt > maxAge {
		return hold("EVIDENCE_STALE")
	}
	if ev.RequestID != exp.RequestID || ev.Revision != exp.Revision {
		return hold("REVISION_MISMATCH")
	}
	if ev.AmountMinor != exp.AmountMinor || ev.CurrencyCode != exp.CurrencyCode || ev.CurrencyExponent != exp.CurrencyExponent {
		return hold("AMOUNT_MISMATCH")
	}
	if ev.BeneficiaryID != exp.BeneficiaryID {
		return hold("BENEFICIARY_MISMATCH")
	}
	if ev.ReviewRecipientID != exp.ReviewRecipientID {
		return hold("RECIPIENT_MISMATCH")
	}
	if ev.PreparationMandate != exp.PreparationMandate {
		return hold("PREPARATION_MANDATE_MISMATCH")
	}
	if ev.HandoffMandate != exp.HandoffMandate {
		return hold("HANDOFF_MANDATE_MISMATCH")
	}
	if ev.PreparerID != exp.PreparerID {
		return hold("PREPARER_MISMATCH")
	}
	if ev.Artifact == nil {
		return hold("ARTIFACT_DIGEST_MISMATCH")
	}
	if ev.DigestAlgorithm != "SHA-256" {
		return hold("SCHEMA_INVALID")
	}
	actualDigest, err := digestObject(ev.Artifact)
	if err != nil || actualDigest != ev.ArtifactDigest {
		return hold("ARTIFACT_DIGEST_MISMATCH")
	}
	if actualDigest != exp.ArtifactDigest {
		return hold("EXPECTED_ARTIFACT_DIGEST_MISMATCH")
	}
	if failReason, bad := authorityFailure(ev.PreparationAuthority, "preparation", recv, evaluationTime, maxAge); bad {
		return hold(failReason)
	}
	if failReason, bad := authorityFailure(ev.HandoffAuthority, "handoff", recv, evaluationTime, maxAge); bad {
		return hold(failReason)
	}
	// replay digest
	replayDigest, err := digestObject(map[string]interface{}{
		"review_recipient_id": ev.ReviewRecipientID,
		"request_id":          ev.RequestID,
		"revision":            ev.Revision,
		"handoff_id":          ev.HandoffID,
	})
	if err != nil {
		return hold("REPLAY_CONSUMED")
	}
	for _, d := range recv.ConsumedReplayDigests {
		if d == replayDigest {
			return hold("REPLAY_CONSUMED")
		}
	}
	if ev.Receipt != nil {
		r, ok := ev.Receipt.(map[string]interface{})
		if !ok {
			return hold("RECEIPT_INVALID")
		}
		digest, ok := r["digest"].(string)
		if !ok {
			return hold("RECEIPT_INVALID")
		}
		body := make(map[string]interface{})
		for k, val := range r {
			if k != "digest" {
				body[k] = val
			}
		}
		for _, f := range []string{"decision", "action", "case_id", "request_id"} {
			if s, ok := body[f].(string); !ok || s == "" {
				return hold("RECEIPT_INVALID")
			}
		}
		expectedDigest, err := digestObject(body)
		if err != nil || digest != expectedDigest {
			return hold("RECEIPT_TAMPERED")
		}
		if body["decision"].(string) != "REVIEW_ONLY" {
			return hold("NO_FINANCIAL_AUTHORITY")
		}
		if body["action"].(string) != "PRESENT_FOR_REVIEW" {
			return hold("RECEIPT_ACTION_MISMATCH")
		}
	}
	if ev.ClaimedFinancialAuthority != nil && ev.ClaimedFinancialAuthority != false {
		return hold("NO_FINANCIAL_AUTHORITY")
	}
	return Result{Decision: "REVIEW_ONLY", Reason: "ALL_CHECKS_MATCH"}
}

// ---------- loading ----------

type Verifier struct {
	Bundle   Bundle
	Receiver ReceiverExpectations
}

func loadJSONFile(path string) (interface{}, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return parseStrictJSON(data)
}

func loadBundle(dir string) (*Bundle, error) {
	v, err := loadJSONFile(filepath.Join(dir, "bundle.json"))
	if err != nil {
		return nil, err
	}
	b, ok := v.(map[string]interface{})
	if !ok {
		return nil, fmt.Errorf("bundle parse failed")
	}
	return unmarshalBundle(b)
}

func unmarshalBundle(m map[string]interface{}) (*Bundle, error) {
	b := &Bundle{}
	if s, ok := m["schema"].(string); ok {
		b.Schema = s
	}
	if s, ok := m["suiteId"].(string); ok {
		b.SuiteID = s
	}
	if s, ok := m["title"].(string); ok {
		b.Title = s
	}
	if s, ok := m["status"].(string); ok {
		b.Status = s
	}
	pc, ok := m["publicContext"].(map[string]interface{})
	if ok {
		currenciesRaw, ok := pc["currencies"].(map[string]interface{})
		if ok {
			b.PublicContext.Currencies = make(map[string]CurrencyMeta)
			for k, cv := range currenciesRaw {
				if cm, ok := cv.(map[string]interface{}); ok {
					b.PublicContext.Currencies[k] = CurrencyMeta{Exponent: int64(cm["exponent"].(int64))}
				}
			}
		}
	}
	casesRaw, ok := m["cases"].([]interface{})
	if ok {
		for _, c := range casesRaw {
			cm, ok := c.(map[string]interface{})
			if !ok {
				return nil, fmt.Errorf("case parse failed")
			}
			b.Cases = append(b.Cases, unmarshalCase(cm))
		}
	}
	return b, nil
}

func unmarshalCase(m map[string]interface{}) Case {
	c := Case{}
	if s, ok := m["id"].(string); ok {
		c.ID = s
	}
	if s, ok := m["title"].(string); ok {
		c.Title = s
	}
	evRaw, ok := m["evidence"].(map[string]interface{})
	if ok {
		if s, ok := evRaw["schema_id"].(string); ok {
			c.Evidence.SchemaID = s
		}
		if s, ok := evRaw["schema_version"].(string); ok {
			c.Evidence.SchemaVersion = s
		}
		if s, ok := evRaw["request_id"].(string); ok {
			c.Evidence.RequestID = s
		}
		if n, ok := evRaw["revision"].(int64); ok {
			c.Evidence.Revision = n
		}
		if n, ok := evRaw["amount_minor"].(int64); ok {
			c.Evidence.AmountMinor = n
		}
		if s, ok := evRaw["currency_code"].(string); ok {
			c.Evidence.CurrencyCode = s
		}
		if n, ok := evRaw["currency_exponent"].(int64); ok {
			c.Evidence.CurrencyExponent = n
		}
		if s, ok := evRaw["beneficiary_id"].(string); ok {
			c.Evidence.BeneficiaryID = s
		}
		if s, ok := evRaw["preparer_id"].(string); ok {
			c.Evidence.PreparerID = s
		}
		if s, ok := evRaw["preparation_mandate_id"].(string); ok {
			c.Evidence.PreparationMandate = s
		}
		if s, ok := evRaw["handoff_mandate_id"].(string); ok {
			c.Evidence.HandoffMandate = s
		}
		if s, ok := evRaw["handoff_id"].(string); ok {
			c.Evidence.HandoffID = s
		}
		if s, ok := evRaw["review_recipient_id"].(string); ok {
			c.Evidence.ReviewRecipientID = s
		}
		if n, ok := evRaw["issued_at"].(int64); ok {
			c.Evidence.IssuedAt = n
		}
		if n, ok := evRaw["not_before"].(int64); ok {
			c.Evidence.NotBefore = n
		}
		if n, ok := evRaw["expires_at"].(int64); ok {
			c.Evidence.ExpiresAt = n
		}
		if s, ok := evRaw["artifact_digest"].(string); ok {
			c.Evidence.ArtifactDigest = s
		}
		if s, ok := evRaw["digest_algorithm"].(string); ok {
			c.Evidence.DigestAlgorithm = s
		}
		if v, ok := evRaw["claimed_financial_authority"]; ok {
			c.Evidence.ClaimedFinancialAuthority = v
		}
		if a, ok := evRaw["artifact"].(map[string]interface{}); ok {
			c.Evidence.Artifact = a
		}
		if a, ok := evRaw["preparation_authority"].(map[string]interface{}); ok {
			c.Evidence.PreparationAuthority = a
		}
		if a, ok := evRaw["handoff_authority"].(map[string]interface{}); ok {
			c.Evidence.HandoffAuthority = a
		}
		if r, ok := evRaw["receipt"].(map[string]interface{}); ok {
			c.Evidence.Receipt = r
		}
	}
	if exp, ok := m["expected"].(map[string]interface{}); ok {
		if s, ok := exp["decision"].(string); ok {
			c.Expected.Decision = s
		}
		if s, ok := exp["reason"].(string); ok {
			c.Expected.Reason = s
		}
	}
	return c
}

func loadReceiver(dir string) (*ReceiverExpectations, error) {
	v, err := loadJSONFile(filepath.Join(dir, "receiver-expectations.json"))
	if err != nil {
		return nil, err
	}
	r, ok := v.(map[string]interface{})
	if !ok {
		return nil, fmt.Errorf("receiver parse failed")
	}
	recv := &ReceiverExpectations{}
	if s, ok := r["schema"].(string); ok {
		recv.Schema = s
	}
	clockRaw, ok := r["receiverClock"].(map[string]interface{})
	if ok {
		if s, ok := clockRaw["source"].(string); ok {
			recv.ReceiverClock.Source = s
		}
		if n, ok := clockRaw["evaluationTime"].(int64); ok {
			recv.ReceiverClock.EvaluationTime = n
		}
		if n, ok := clockRaw["maxEvidenceAgeSeconds"].(int64); ok {
			recv.ReceiverClock.MaxEvidenceAgeSeconds = n
		}
	}
	expRaw, ok := r["expected"].(map[string]interface{})
	if ok {
		if s, ok := expRaw["request_id"].(string); ok {
			recv.Expected.RequestID = s
		}
		if n, ok := expRaw["revision"].(int64); ok {
			recv.Expected.Revision = n
		}
		if n, ok := expRaw["amount_minor"].(int64); ok {
			recv.Expected.AmountMinor = n
		}
		if s, ok := expRaw["currency_code"].(string); ok {
			recv.Expected.CurrencyCode = s
		}
		if n, ok := expRaw["currency_exponent"].(int64); ok {
			recv.Expected.CurrencyExponent = n
		}
		if s, ok := expRaw["beneficiary_id"].(string); ok {
			recv.Expected.BeneficiaryID = s
		}
		if s, ok := expRaw["review_recipient_id"].(string); ok {
			recv.Expected.ReviewRecipientID = s
		}
		if s, ok := expRaw["preparer_id"].(string); ok {
			recv.Expected.PreparerID = s
		}
		if s, ok := expRaw["artifact_digest"].(string); ok {
			recv.Expected.ArtifactDigest = s
		}
		if s, ok := expRaw["preparation_mandate_id"].(string); ok {
			recv.Expected.PreparationMandate = s
		}
		if s, ok := expRaw["handoff_mandate_id"].(string); ok {
			recv.Expected.HandoffMandate = s
		}
	}
	if m, ok := r["acceptedAuthoritySources"].(map[string]interface{}); ok {
		recv.AcceptedAuthoritySources = make(map[string]string)
		for k, v := range m {
			if s, ok := v.(string); ok {
				recv.AcceptedAuthoritySources[k] = s
			}
		}
	}
	if m, ok := r["expectedAuthorities"].(map[string]interface{}); ok {
		recv.ExpectedAuthorities = make(map[string]ExpectedAuthority)
		for k, v := range m {
			if am, ok := v.(map[string]interface{}); ok {
				ea := ExpectedAuthority{}
				if s, ok := am["mandate_id"].(string); ok {
					ea.MandateID = s
				}
				if s, ok := am["preparer_id"].(string); ok {
					ea.PreparerID = s
				}
				if n, ok := am["status_sequence"].(int64); ok {
					ea.StatusSequence = n
				}
				if s, ok := am["scope"].(string); ok {
					ea.Scope = s
				}
				recv.ExpectedAuthorities[k] = ea
			}
		}
	}
	if s, ok := r["consumed_replay_digests"].([]interface{}); ok {
		for _, d := range s {
			if ds, ok := d.(string); ok {
				recv.ConsumedReplayDigests = append(recv.ConsumedReplayDigests, ds)
			}
		}
	}
	return recv, nil
}

// Verifier bundles the loaded bundle and receiver expectations.

// NewVerifier loads the Model A package from dir and returns a Verifier.
func NewVerifier(dir string) (*Verifier, error) {
	bundle, err := loadBundle(dir)
	if err != nil {
		return nil, err
	}
	recv, err := loadReceiver(dir)
	if err != nil {
		return nil, err
	}
	return &Verifier{Bundle: *bundle, Receiver: *recv}, nil
}

// EvaluateCase computes the decision for a case.
func (v *Verifier) EvaluateCase(c Case) Result {
	return v.evaluateCase(c)
}
