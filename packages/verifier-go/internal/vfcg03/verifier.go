package vfcg03

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type Manifest struct {
	SuiteID string            `json:"suiteId"`
	Schema  string            `json:"schema"`
	Files   map[string]string `json:"files"`
}

type Bundle struct {
	Schema        string        `json:"schema"`
	SuiteID       string        `json:"suiteId"`
	Synthetic     bool          `json:"synthetic"`
	PublicContext PublicContext `json:"publicContext"`
	Cases         []Case        `json:"cases"`
	Boundary      Boundary      `json:"boundary"`
}

type PublicContext struct {
	AgreedEvaluationTime     int64 `json:"agreedEvaluationTime"`
	MaxStatusAgeSeconds      int64 `json:"maxStatusAgeSeconds"`
	RequireExternalManifestPin bool `json:"requireExternalManifestPin"`
}

type Boundary struct {
	Notes []string `json:"notes"`
}

type Case struct {
	ID       string   `json:"id"`
	Inputs   Inputs   `json:"inputs"`
	Expected Expected `json:"expected"`
}

type Inputs struct {
	EvaluationTime int64         `json:"evaluationTime"`
	Invoice        Invoice       `json:"invoice"`
	Mandate        Mandate       `json:"mandate"`
	AuthorityStore AuthorityRef  `json:"authorityStore"`
}

type Invoice struct {
	InvoiceID  string `json:"invoiceId"`
	MerchantID string `json:"merchantId"`
	Amount     string `json:"amount"`
	Currency   string `json:"currency"`
	Asset      string `json:"asset"`
	Payee      string `json:"payee"`
	IntentHash string `json:"intentHash"`
}

type Mandate struct {
	MandateID       string `json:"mandateId"`
	MandateRevision int64  `json:"mandateRevision"`
	MerchantID      string `json:"merchantId"`
	AmountLimit     string `json:"amountLimit"`
	Currency        string `json:"currency"`
	Asset           string `json:"asset"`
	Payee           string `json:"payee"`
	IntentHash      string `json:"intentHash"`
	ExpiresAt       int64  `json:"expiresAt"`
}

type AuthorityRef struct {
	File     string `json:"file"`
	RecordID string `json:"recordId"`
}

type AuthorityStore struct {
	StoreID         string          `json:"storeId"`
	AuthoritySource string          `json:"authoritySource"`
	Record          AuthorityRecord `json:"record"`
}

type AuthorityRecord struct {
	RecordID        string `json:"recordId"`
	MandateID       string `json:"mandateId"`
	MandateRevision int64  `json:"mandateRevision"`
	Status          string `json:"status"`
	StatusSequence  int64  `json:"statusSequence"`
	ObservedAt      int64  `json:"observedAt"`
}

type Expected struct {
	Decision string `json:"decision"`
	Reason   string `json:"reason"`
}

type Decision struct {
	Decision string `json:"decision"`
	Reason   string `json:"reason"`
}

type CaseResult struct {
	ID       string   `json:"id"`
	OK       bool     `json:"ok"`
	Computed Decision `json:"computed"`
	Expected Expected `json:"expected"`
}

type VerifyResult struct {
	OK            bool         `json:"ok"`
	Errors        []string     `json:"errors"`
	CaseCount     int          `json:"caseCount"`
	CaseResults   []CaseResult `json:"caseResults"`
	ManifestSHA256 string      `json:"manifestSha256"`
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func readJSON(path string, v interface{}) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func isNonEmpty(s string) bool { return len(s) > 0 }

func verifyManifestIntegrity(dir, expectedManifestSHA256 string, requirePin bool) (bool, string, []string, string, *Manifest) {
	manifestPath := filepath.Join(dir, "manifest.json")
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return false, "MANIFEST_UNREADABLE", []string{"manifest unreadable"}, "", nil
	}
	manifestSHA := sha256Hex(raw)
	if requirePin && !isNonEmpty(expectedManifestSHA256) {
		return false, "MANIFEST_PIN_REQUIRED", []string{"external manifest pin required (--expected-manifest-sha256)"}, manifestSHA, nil
	}
	if isNonEmpty(expectedManifestSHA256) && manifestSHA != expectedManifestSHA256 {
		return false, "MANIFEST_PIN_MISMATCH", []string{"manifest pin mismatch"}, manifestSHA, nil
	}
	var manifest Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return false, "MANIFEST_INVALID", []string{"manifest invalid json"}, manifestSHA, nil
	}
	if manifest.Files == nil || len(manifest.Files) == 0 {
		return false, "MANIFEST_INVALID", []string{"manifest.files missing"}, manifestSHA, &manifest
	}
	keys := make([]string, 0, len(manifest.Files))
	for k := range manifest.Files { keys = append(keys, k) }
	sort.Strings(keys)
	var errs []string
	for _, name := range keys {
		expected := manifest.Files[name]
		if !isNonEmpty(name) || strings.Contains(name, "..") || strings.Contains(name, "/") || strings.Contains(name, "\\") || filepath.IsAbs(name) {
			errs = append(errs, "invalid entry:"+name)
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			errs = append(errs, "missing:"+name)
			continue
		}
		actual := sha256Hex(b)
		if actual != expected {
			errs = append(errs, "hash_mismatch:"+name)
		}
	}
	if len(errs) > 0 {
		return false, "MANIFEST_INTEGRITY_FAIL", errs, manifestSHA, &manifest
	}
	return true, "OK", nil, manifestSHA, &manifest
}

func loadStore(dir, file string) (*AuthorityStore, *AuthorityRecord, string) {
	if !isNonEmpty(file) || strings.Contains(file, "..") || strings.Contains(file, "/") || strings.Contains(file, "\\") {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	var store AuthorityStore
	if err := readJSON(filepath.Join(dir, file), &store); err != nil {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	rec := store.Record
	if !isNonEmpty(store.AuthoritySource) || !isNonEmpty(store.StoreID) {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	if store.AuthoritySource != "vaultfire:authority:synthetic:v1" {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	if !isNonEmpty(rec.RecordID) || !isNonEmpty(rec.MandateID) || !isNonEmpty(rec.Status) {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	if rec.MandateRevision == 0 && rec.Status == "" { // weak guard; real checks below
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	if rec.Status != "ACTIVE" && rec.Status != "REVOKED" {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	if rec.StatusSequence < 1 {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	// ObservedAt/MandateRevision must be present integers; JSON unmarshal gives zero when missing - treat zero as invalid for these fields
	if rec.ObservedAt <= 0 || rec.MandateRevision <= 0 {
		return nil, nil, "UNVERIFIABLE_STATUS"
	}
	return &store, &rec, "OK"
}

func evalCase(c Case, bundle Bundle, dir string) Decision {
	inp := c.Inputs
	ctx := bundle.PublicContext
	agreed := ctx.AgreedEvaluationTime
	if agreed == 0 || inp.EvaluationTime == 0 || inp.EvaluationTime != agreed {
		return Decision{Decision: "HOLD", Reason: "INVALID_CONTEXT"}
	}
	inv := inp.Invoice
	mand := inp.Mandate
	ref := inp.AuthorityStore
	// required fields
	for _, s := range []string{inv.InvoiceID, inv.MerchantID, inv.Amount, inv.Currency, inv.Asset, inv.Payee, inv.IntentHash} {
		if !isNonEmpty(s) { return Decision{Decision: "HOLD", Reason: "INVALID_CONTEXT"} }
	}
	for _, s := range []string{mand.MandateID, mand.MerchantID, mand.AmountLimit, mand.Currency, mand.Asset, mand.Payee, mand.IntentHash} {
		if !isNonEmpty(s) { return Decision{Decision: "HOLD", Reason: "INVALID_CONTEXT"} }
	}
	if mand.MandateRevision <= 0 || mand.ExpiresAt <= 0 { return Decision{Decision: "HOLD", Reason: "INVALID_CONTEXT"} }

	store, rec, reason := loadStore(dir, ref.File)
	_ = store
	if reason != "OK" { return Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"} }
	if ref.RecordID != rec.RecordID { return Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"} }
	if rec.MandateID != mand.MandateID || rec.MandateRevision != mand.MandateRevision {
		return Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"}
	}
	now := inp.EvaluationTime
	maxAge := ctx.MaxStatusAgeSeconds
	if maxAge < 0 { return Decision{Decision: "HOLD", Reason: "INVALID_CONTEXT"} }
	if rec.ObservedAt > now { return Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"} }
	if (now - rec.ObservedAt) > maxAge { return Decision{Decision: "HOLD", Reason: "STALE_STATUS"} }
	if now >= mand.ExpiresAt { return Decision{Decision: "HOLD", Reason: "REVOKED_OR_EXPIRED"} }
	if rec.Status == "REVOKED" { return Decision{Decision: "HOLD", Reason: "REVOKED_OR_EXPIRED"} }
	if rec.Status != "ACTIVE" { return Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"} }
	match := inv.MerchantID == mand.MerchantID && inv.Amount == mand.AmountLimit && inv.Currency == mand.Currency && inv.Asset == mand.Asset && inv.Payee == mand.Payee && inv.IntentHash == mand.IntentHash
	if !match { return Decision{Decision: "HOLD", Reason: "MISMATCH"} }
	return Decision{Decision: "MATCH", Reason: "ALL_FIELDS_MATCH_WITH_FRESH_ACTIVE_AUTHORITY"}
}

func VerifyBundle(bundle Bundle, dir string, expectedManifestSHA256 string, requirePin bool) VerifyResult {
	var errors []string
	var caseResults []CaseResult
	okIntegrity, _, integrityErrs, manifestSHA, _ := verifyManifestIntegrity(dir, expectedManifestSHA256, requirePin)
	for _, e := range integrityErrs { errors = append(errors, "integrity: "+e) }
	if bundle.Schema != "vaultfire.vf-cg-03.bundle/1" { errors = append(errors, "bad schema") }
	if !bundle.Synthetic { errors = append(errors, "synthetic must be true") }
	required := []string{"case-01-invoice-preparation-match","case-02-recipient-mismatch-hold","case-03-amount-mismatch-hold","case-04-intent-mismatch-hold","case-05-revoked-authority-hold","case-06-stale-authority-hold","case-07-missing-authority-hold","case-08-expired-before-evaluation-hold","case-09-expiry-boundary-hold","case-10-authority-source-mismatch-hold"}
	ids := map[string]bool{}
	for _, c := range bundle.Cases { ids[c.ID] = true }
	for _, r := range required { if !ids[r] { errors = append(errors, "missing "+r) } }
	for _, c := range bundle.Cases {
		computed := Decision{Decision: "HOLD", Reason: "UNVERIFIABLE_STATUS"}
		if okIntegrity { computed = evalCase(c, bundle, dir) }
		ok := computed.Decision == c.Expected.Decision && computed.Reason == c.Expected.Reason
		caseResults = append(caseResults, CaseResult{ID: c.ID, OK: ok, Computed: computed, Expected: c.Expected})
		if !ok { errors = append(errors, fmt.Sprintf("%s: computed %s/%s != expected %s/%s", c.ID, computed.Decision, computed.Reason, c.Expected.Decision, c.Expected.Reason)) }
	}
	hasMatchBoundary := false
	hasFailClosed := false
	for _, n := range bundle.Boundary.Notes {
		lower := strings.ToLower(n)
		if strings.Contains(n, "MATCH") && strings.Contains(lower, "review input only") { hasMatchBoundary = true }
		if strings.Contains(lower, "hold/unverifiable") || strings.Contains(lower, "fail closed") { hasFailClosed = true }
	}
	if !hasMatchBoundary { errors = append(errors, "boundary must state MATCH is review input only") }
	if !hasFailClosed { errors = append(errors, "boundary must state fail-closed") }
	return VerifyResult{OK: len(errors) == 0, Errors: errors, CaseCount: len(bundle.Cases), CaseResults: caseResults, ManifestSHA256: manifestSHA}
}
