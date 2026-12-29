package vfma

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func manifestPin(dir string) (string, error) {
	data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

func TestModelAVerifierPinAndCases(t *testing.T) {
	dir := "../../../../examples/vaultfire-model-a"
	pin, err := manifestPin(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := verifyManifest(dir, pin, true); err != nil {
		t.Fatalf("manifest pin verification failed: %v", err)
	}
	v, err := NewVerifier(dir)
	if err != nil {
		t.Fatalf("load failed: %v", err)
	}
	if len(v.Bundle.Cases) != 28 {
		t.Fatalf("expected 28 cases, got %d", len(v.Bundle.Cases))
	}
	for _, c := range v.Bundle.Cases {
		r := v.EvaluateCase(c)
		if r.Decision != c.Expected.Decision || r.Reason != c.Expected.Reason {
			t.Errorf("%s: computed %s/%s, expected %s/%s", c.ID, r.Decision, r.Reason, c.Expected.Decision, c.Expected.Reason)
		}
	}
}

func TestModelAVerifierWrongPinFails(t *testing.T) {
	dir := "../../../../examples/vaultfire-model-a"
	_, err := verifyManifest(dir, "sha256:"+string(make([]byte, 64)), true)
	if err == nil {
		t.Fatal("expected MANIFEST_PIN_MISMATCH")
	}
}

func TestModelAVerifierTamperedReceiverExpectationsFlipA01(t *testing.T) {
	dir := "../../../../examples/vaultfire-model-a"
	src, err := os.ReadFile(filepath.Join(dir, "receiver-expectations.json"))
	if err != nil {
		t.Fatal(err)
	}
	tampered := string(src)
	tampered = replaceAllStr(tampered, "sha256:e15e0ca54c4195be8a8c9e4a8593f8f714e28a1fbe0aad1ecf098667902bf27c", "sha256:"+strings.Repeat("0", 64))
	tmp := t.TempDir()
	if err := os.WriteFile(filepath.Join(tmp, "receiver-expectations.json"), []byte(tampered), 0644); err != nil {
		t.Fatal(err)
	}
	bundleSrc, err := os.ReadFile(filepath.Join(dir, "bundle.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "bundle.json"), bundleSrc, 0644); err != nil {
		t.Fatal(err)
	}
	v, err := NewVerifier(tmp)
	if err != nil {
		t.Fatalf("load failed: %v", err)
	}
	for _, c := range v.Bundle.Cases {
		if c.ID != "A01" {
			continue
		}
		r := v.EvaluateCase(c)
		if r.Decision != "HOLD" || r.Reason != "EXPECTED_ARTIFACT_DIGEST_MISMATCH" {
			t.Errorf("A01: computed %s/%s, expected HOLD/EXPECTED_ARTIFACT_DIGEST_MISMATCH", r.Decision, r.Reason)
		}
		return
	}
	t.Fatal("case A01 not found")
}

func replaceAllStr(s, old, new string) string {
	var out []byte
	for i := 0; i < len(s); {
		if i+len(old) <= len(s) && s[i:i+len(old)] == old {
			out = append(out, new...)
			i += len(old)
		} else {
			out = append(out, s[i])
			i++
		}
	}
	return string(out)
}
