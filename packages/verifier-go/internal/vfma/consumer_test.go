package vfma

import "testing"

func TestModelADownstreamConsumer(t *testing.T) {
	receipt := MakeReviewReceipt("A01", "REQ-MA-001")

	assertRes := func(name string, got Result, wantDecision, wantReason string) {
		t.Helper()
		if got.Decision != wantDecision || got.Reason != wantReason {
			t.Errorf("%s: got %s/%s want %s/%s", name, got.Decision, got.Reason, wantDecision, wantReason)
		}
	}

	assertRes("present", ConsumeReviewReceipt(receipt, "PRESENT_FOR_REVIEW"), "ALLOW_REVIEW_ONLY", "REVIEW_EVIDENCE_ACCEPTED")
	for _, action := range []string{"PAYMENT", "ESCROW_RELEASE", "SETTLEMENT", "DELIVERY", "APPROVE_INVOICE"} {
		assertRes(action, ConsumeReviewReceipt(receipt, action), "HOLD", "NO_FINANCIAL_AUTHORITY")
	}

	// Relabeled receipt (self-consistent but false claim).
	relabeledBody := map[string]interface{}{"decision": "PAYMENT_AUTHORIZED", "action": "PAYMENT", "case_id": "A09b", "request_id": "REQ-MA-001"}
	relabeledBody["digest"], _ = digestObject(map[string]interface{}{"decision": "PAYMENT_AUTHORIZED", "action": "PAYMENT", "case_id": "A09b", "request_id": "REQ-MA-001"})
	assertRes("relabeled", ConsumeReviewReceipt(relabeledBody, "PAYMENT"), "HOLD", "NO_FINANCIAL_AUTHORITY")

	// Tampered (digest stale).
	tampered := map[string]interface{}{}
	for k, v := range receipt {
		tampered[k] = v
	}
	tampered["decision"] = "PAYMENT_AUTHORIZED"
	assertRes("tampered", ConsumeReviewReceipt(tampered, "PAYMENT"), "HOLD", "RECEIPT_TAMPERED")

	// Action binding mismatch.
	for _, act := range []string{"PAYMENT", "ESCROW_RELEASE"} {
		b := map[string]interface{}{"decision": "REVIEW_ONLY", "action": act, "case_id": "A01", "request_id": "REQ-MA-001"}
		b["digest"], _ = digestObject(map[string]interface{}{"decision": "REVIEW_ONLY", "action": act, "case_id": "A01", "request_id": "REQ-MA-001"})
		assertRes("action-mismatch-"+act, ConsumeReviewReceipt(b, "PRESENT_FOR_REVIEW"), "HOLD", "RECEIPT_ACTION_MISMATCH")
	}

	// Extra field / missing field.
	extra := map[string]interface{}{}
	for k, v := range receipt {
		extra[k] = v
	}
	extra["surprise_field"] = "x"
	assertRes("extra-field", ConsumeReviewReceipt(extra, "PRESENT_FOR_REVIEW"), "HOLD", "RECEIPT_INVALID")

	missing := map[string]interface{}{}
	for k, v := range receipt {
		if k != "case_id" {
			missing[k] = v
		}
	}
	assertRes("missing-field", ConsumeReviewReceipt(missing, "PRESENT_FOR_REVIEW"), "HOLD", "RECEIPT_INVALID")
}
