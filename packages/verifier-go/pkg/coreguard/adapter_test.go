package coreguard

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestFilesystemAdapter_LoadsFixture(t *testing.T) {
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok { t.Fatal("runtime.Caller failed") }
	dir := filepath.Join(filepath.Dir(thisFile), "..", "..", "..", "..", "examples", "vaultfire-vf-cg-03")
	abs, _ := filepath.Abs(dir)
	files, err := (FilesystemAdapter{Dir: abs}).LoadVFCG03Files()
	if err != nil { t.Fatal(err) }
	if len(files) == 0 { t.Fatal("expected files") }
	res := VerifyVFCG03Files(FileMapInput{Files: files}, VerifyOptions{ExpectedManifestSHA256: "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c", RequireManifestPin: true})
	if !res.OK { t.Fatalf("expected ok: %v", res.Errors) }
}

func TestInlineMapAdapter(t *testing.T) {
	m := map[string][]byte{"a.txt": []byte("hello")}
	out, err := (InlineMapAdapter{Files: m}).LoadVFCG03Files()
	if err != nil { t.Fatal(err) }
	out["a.txt"][0] = 'X'
	if m["a.txt"][0] != 'h' { t.Fatal("adapter must copy") }
	_ = os.ErrNotExist
}
