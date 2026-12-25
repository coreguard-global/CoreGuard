package coreguard

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func fixtureDir(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok { t.Fatal("runtime.Caller failed") }
	dir := filepath.Join(filepath.Dir(thisFile), "..", "..", "..", "..", "examples", "vaultfire-vf-cg-03")
	abs, err := filepath.Abs(dir)
	if err != nil { t.Fatal(err) }
	return abs
}

func loadFixtureFiles(t *testing.T, dir string) map[string][]byte {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil { t.Fatal(err) }
	out := map[string][]byte{}
	for _, e := range entries {
		if e.IsDir() { continue }
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil { t.Fatal(err) }
		out[e.Name()] = b
	}
	return out
}

func TestVerifyVFCG03Files_PinnedParity(t *testing.T) {
	dir := fixtureDir(t)
	files := loadFixtureFiles(t, dir)
	res := VerifyVFCG03Files(FileMapInput{Files: files}, VerifyOptions{
		ExpectedManifestSHA256: "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c",
		RequireManifestPin:     true,
	})
	if !res.OK {
		t.Fatalf("expected OK, got errors: %v", res.Errors)
	}
	if res.CaseCount != 10 { t.Fatalf("expected 10 cases, got %d", res.CaseCount) }
}

func TestVerifyVFCG03Files_FailClosed(t *testing.T) {
	dir := fixtureDir(t)
	files := loadFixtureFiles(t, dir)

	// missing pin
	res := VerifyVFCG03Files(FileMapInput{Files: files}, VerifyOptions{RequireManifestPin: true})
	if res.OK { t.Fatal("expected fail when pin required") }

	// wrong pin
	res = VerifyVFCG03Files(FileMapInput{Files: files}, VerifyOptions{ExpectedManifestSHA256: "sha256:" + "0"+repeat("0",63), RequireManifestPin: true})
	if res.OK { t.Fatal("expected fail on wrong pin") }

	// tampered file
	bad := loadFixtureFiles(t, dir)
	bad["authority-active.json"] = []byte(`{"tampered":true}`)
	res = VerifyVFCG03Files(FileMapInput{Files: bad}, VerifyOptions{ExpectedManifestSHA256: "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c", RequireManifestPin: true})
	if res.OK { t.Fatal("expected fail on tampered file") }

	// missing files
	res = VerifyVFCG03Files(FileMapInput{Files: map[string][]byte{"bundle.json": files["bundle.json"]}}, VerifyOptions{RequireManifestPin: false})
	if res.OK { t.Fatal("expected fail on missing manifest/files") }
}

func repeat(s string, n int) string { out := ""; for i := 0; i < n; i++ { out += s }; return out }
