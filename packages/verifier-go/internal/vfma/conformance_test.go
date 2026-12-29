package vfma

import "testing"

func TestModelAConformanceVectors(t *testing.T) {
	dir := "../../../../examples/vaultfire-model-a"
	results, err := VerifyConformance(dir)
	if err != nil {
		t.Fatalf("verify conformance: %v", err)
	}
	if len(results) != 7 {
		t.Fatalf("expected 7 vectors, got %d", len(results))
	}
	for _, r := range results {
		if !r.OK {
			t.Errorf("%s: canonical mismatch\ncomputed: %s\nexpected: %s", r.ID, r.Computed, r.Expected)
		}
	}
}
