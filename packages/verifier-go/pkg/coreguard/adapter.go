package coreguard

import (
	"os"
	"path/filepath"
)

// EvidenceAdapter loads verification inputs from a source (filesystem, inline map, future signed bundle source).
// Reference/offline only. Adapters must not claim live rail/authority truth.
type EvidenceAdapter interface {
	LoadVFCG03Files() (map[string][]byte, error)
}

type FilesystemAdapter struct {
	Dir string
}

func (a FilesystemAdapter) LoadVFCG03Files() (map[string][]byte, error) {
	entries, err := os.ReadDir(a.Dir)
	if err != nil { return nil, err }
	out := map[string][]byte{}
	for _, e := range entries {
		if e.IsDir() { continue }
		b, err := os.ReadFile(filepath.Join(a.Dir, e.Name()))
		if err != nil { return nil, err }
		out[e.Name()] = b
	}
	return out, nil
}

type InlineMapAdapter struct {
	Files map[string][]byte
}

func (a InlineMapAdapter) LoadVFCG03Files() (map[string][]byte, error) {
	out := make(map[string][]byte, len(a.Files))
	for k, v := range a.Files {
		cp := make([]byte, len(v))
		copy(cp, v)
		out[k] = cp
	}
	return out, nil
}
