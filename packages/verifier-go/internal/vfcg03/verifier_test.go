package vfcg03

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func fixtureDir(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok { t.Fatal("runtime.Caller failed") }
	// this file: packages/verifier-go/internal/vfcg03/verifier_test.go
	// fixture:   examples/vaultfire-vf-cg-03
	dir := filepath.Join(filepath.Dir(thisFile), "..", "..", "..", "..", "examples", "vaultfire-vf-cg-03")
	abs, err := filepath.Abs(dir)
	if err != nil { t.Fatal(err) }
	return abs
}

func loadBundle(t *testing.T, dir string) Bundle {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "bundle.json"))
	if err != nil { t.Fatal(err) }
	var bundle Bundle
	if err := json.Unmarshal(b, &bundle); err != nil { t.Fatal(err) }
	return bundle
}

func manifestPin(t *testing.T, dir string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil { t.Fatal(err) }
	// recompute to be exact
	return sha256Hex(b)
}

func TestVerifyVF_CG_03_PinnedFixture(t *testing.T) {
	dir := fixtureDir(t)
	bundle := loadBundle(t, dir)
	pin := manifestPin(t, dir)
	if pin != "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c" {
		t.Fatalf("unexpected manifest pin: %s", pin)
	}
	res := VerifyBundle(bundle, dir, pin, true)
	if !res.OK {
		for _, e := range res.Errors { t.Errorf("error: %s", e) }
		t.Fatalf("expected OK")
	}
	if res.CaseCount != 10 { t.Fatalf("expected 10 cases, got %d", res.CaseCount) }
	for _, c := range res.CaseResults {
		if !c.OK {
			t.Fatalf("case %s: got %s/%s expected %s/%s", c.ID, c.Computed.Decision, c.Computed.Reason, c.Expected.Decision, c.Expected.Reason)
		}
	}
}

func TestVerifyVF_CG_03_FailsClosed(t *testing.T) {
	dir := fixtureDir(t)
	bundle := loadBundle(t, dir)
	pin := manifestPin(t, dir)

	// missing pin when required
	res := VerifyBundle(bundle, dir, "", true)
	if res.OK { t.Fatal("expected fail when pin required but missing") }

	// wrong pin
	bad := "sha256:" + "0000000000000000000000000000000000000000000000000000000000000000"
	res2 := VerifyBundle(bundle, dir, bad, true)
	if res2.OK { t.Fatal("expected fail on bad pin") }

	// tampered store -> manifest integrity fail
	tmp := t.TempDir()
	entries, err := os.ReadDir(dir)
	if err != nil { t.Fatal(err) }
	for _, e := range entries {
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil { t.Fatal(err) }
		if err := os.WriteFile(filepath.Join(tmp, e.Name()), b, 0644); err != nil { t.Fatal(err) }
	}
	// tamper authority-active.json
	storePath := filepath.Join(tmp, "authority-active.json")
	sb, _ := os.ReadFile(storePath)
	var store map[string]any
	if err := json.Unmarshal(sb, &store); err != nil { t.Fatal(err) }
	rec := store["record"].(map[string]any)
	rec["status"] = "REVOKED"
	out, _ := json.MarshalIndent(store, "", "  ")
	if err := os.WriteFile(storePath, out, 0644); err != nil { t.Fatal(err) }
	var bundle2 Bundle
	bb, _ := os.ReadFile(filepath.Join(tmp, "bundle.json"))
	json.Unmarshal(bb, &bundle2)
	res3 := VerifyBundle(bundle2, tmp, pin, true) // pin is for original manifest; but manifest file hash check should fail first? pin matches manifest bytes we copied; but authority-active hash mismatches manifest
	if res3.OK { t.Fatal("expected fail on tampered store") }
	foundIntegrity := false
	for _, e := range res3.Errors { if len(e) > 10 && e[:10] == "integrity:" { foundIntegrity = true } }
	if !foundIntegrity { t.Fatalf("expected integrity error, got %v", res3.Errors) }

	// bad sequence case should be UNVERIFIABLE
	c := bundle.Cases[0]
	c.Inputs.AuthorityStore.File = "authority-bad-seq.json"
	c.Inputs.AuthorityStore.RecordID = "AS-001-BADSEQ"
	// evaluate directly
	d := evalCase(c, bundle, dir)
	if d.Decision != "HOLD" || d.Reason != "UNVERIFIABLE_STATUS" {
		t.Fatalf("expected HOLD/UNVERIFIABLE_STATUS got %s/%s", d.Decision, d.Reason)
	}
	_ = pin
}

func repeat(s string, n int) string { out := ""; for i:=0;i<n;i++ { out += s }; return out }
