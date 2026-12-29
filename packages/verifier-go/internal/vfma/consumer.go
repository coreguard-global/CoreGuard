package vfma

import "sort"

// MakeReviewReceipt builds a synthetic REVIEW_ONLY receipt.
func MakeReviewReceipt(caseID, requestID string) map[string]interface{} {
	body := map[string]interface{}{
		"decision":   "REVIEW_ONLY",
		"action":     "PRESENT_FOR_REVIEW",
		"case_id":    caseID,
		"request_id": requestID,
	}
	d, _ := digestObject(body)
	body["digest"] = d
	return body
}

var receiptFields = []string{"decision", "action", "case_id", "request_id"}

// ConsumeReviewReceipt evaluates a receipt for a requested downstream action.
func ConsumeReviewReceipt(receipt interface{}, attemptedAction string) Result {
	r, ok := receipt.(map[string]interface{})
	if !ok {
		return Result{Decision: "HOLD", Reason: "RECEIPT_INVALID"}
	}
	keys := make([]string, 0, len(r))
	for k := range r {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	expectedKeys := append([]string{}, receiptFields...)
	expectedKeys = append(expectedKeys, "digest")
	sort.Strings(expectedKeys)
	if len(keys) != len(expectedKeys) {
		return Result{Decision: "HOLD", Reason: "RECEIPT_INVALID"}
	}
	for i := range keys {
		if keys[i] != expectedKeys[i] {
			return Result{Decision: "HOLD", Reason: "RECEIPT_INVALID"}
		}
	}
	body := make(map[string]interface{})
	for k, v := range r {
		if k != "digest" {
			body[k] = v
		}
	}
	for _, f := range receiptFields {
		s, ok := body[f].(string)
		if !ok || s == "" {
			return Result{Decision: "HOLD", Reason: "RECEIPT_INVALID"}
		}
	}
	digest, ok := r["digest"].(string)
	if !ok {
		return Result{Decision: "HOLD", Reason: "RECEIPT_INVALID"}
	}
	expectedDigest, err := digestObject(body)
	if err != nil || digest != expectedDigest {
		return Result{Decision: "HOLD", Reason: "RECEIPT_TAMPERED"}
	}
	if body["decision"].(string) != "REVIEW_ONLY" {
		return Result{Decision: "HOLD", Reason: "NO_FINANCIAL_AUTHORITY"}
	}
	if body["action"].(string) != "PRESENT_FOR_REVIEW" {
		return Result{Decision: "HOLD", Reason: "RECEIPT_ACTION_MISMATCH"}
	}
	if attemptedAction == "PRESENT_FOR_REVIEW" {
		return Result{Decision: "ALLOW_REVIEW_ONLY", Reason: "REVIEW_EVIDENCE_ACCEPTED"}
	}
	return Result{Decision: "HOLD", Reason: "NO_FINANCIAL_AUTHORITY"}
}
