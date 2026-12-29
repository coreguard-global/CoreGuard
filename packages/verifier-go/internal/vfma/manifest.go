// Manifest verification: checks the external manifest pin, the
// manifest file set, and the per-file SHA-256 entries.
package vfma

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
)

// ---------- manifest verification ----------

var expectedManifestFiles = []string{
	"README.md",
	"build.mjs",
	"bundle.json",
	"downstream-consumer.mjs",
	"downstream_consumer.py",
	"jcs-vectors.json",
	"receiver-expectations.json",
	"verify.mjs",
	"verify.py",
}

type Manifest struct {
	Schema string            `json:"schema"`
	Files  map[string]string `json:"files"`
}

func verifyManifest(dir string, expectedPin string, requirePin bool) (string, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return "", fmt.Errorf("MANIFEST_READ_ERROR")
	}
	actual := sha256Hex(raw)
	if requirePin && expectedPin == "" {
		return actual, fmt.Errorf("MANIFEST_PIN_REQUIRED")
	}
	if expectedPin != "" && expectedPin != actual {
		return actual, fmt.Errorf("MANIFEST_PIN_MISMATCH")
	}
	manifest, err := parseStrictJSON(raw)
	if err != nil {
		return actual, err
	}
	m, ok := manifest.(map[string]interface{})
	if !ok {
		return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
	}
	filesRaw, ok := m["files"].(map[string]interface{})
	if !ok {
		return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
	}
	files := make(map[string]string)
	for k, v := range filesRaw {
		files[k] = v.(string)
	}
	listed := make([]string, 0, len(files))
	for k := range files {
		listed = append(listed, k)
	}
	sortStrings(listed)
	if len(listed) != len(expectedManifestFiles) {
		return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
	}
	for i, name := range expectedManifestFiles {
		if listed[i] != name {
			return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() || e.Type()&os.ModeSymlink != 0 {
			return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
		}
		names = append(names, e.Name())
	}
	sortStrings(names)
	allowed := append([]string{}, expectedManifestFiles...)
	allowed = append(allowed, "manifest.json")
	sortStrings(allowed)
	if len(names) != len(allowed) {
		return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
	}
	for i, n := range names {
		if n != allowed[i] {
			return actual, fmt.Errorf("MANIFEST_FILE_SET_MISMATCH")
		}
	}
	for _, name := range expectedManifestFiles {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return actual, fmt.Errorf("MANIFEST_HASH_MISMATCH:"+name)
		}
		h := sha256Sum(data)
		if "sha256:"+hex.EncodeToString(h[:]) != files[name] {
			return actual, fmt.Errorf("MANIFEST_HASH_MISMATCH:"+name)
		}
	}
	return actual, nil
}

func sortStrings(s []string) {
	for i := 0; i < len(s); i++ {
		for j := i + 1; j < len(s); j++ {
			if s[j] < s[i] {
				s[i], s[j] = s[j], s[i]
			}
		}
	}
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func sha256Sum(b []byte) [32]byte { return sha256.Sum256(b) }
