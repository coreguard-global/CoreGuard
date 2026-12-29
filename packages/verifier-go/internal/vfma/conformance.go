package vfma

import (
	"fmt"
	"os"
	"path/filepath"
)

type ConformanceVector struct {
	ID        string      `json:"id"`
	Input     interface{} `json:"input"`
	Canonical string      `json:"canonical"`
}

type ConformanceResult struct {
	ID       string
	OK       bool
	Computed string
	Expected string
	Digest   string
}

func VerifyConformance(dir string) ([]ConformanceResult, error) {
	data, err := os.ReadFile(filepath.Join(dir, "jcs-vectors.json"))
	if err != nil {
		return nil, err
	}
	v, err := parseStrictJSON(data)
	if err != nil {
		return nil, err
	}
	root, ok := v.(map[string]interface{})
	if !ok {
		return nil, fmt.Errorf("MALFORMED_JSON")
	}
	vecs, ok := root["vectors"].([]interface{})
	if !ok {
		return nil, fmt.Errorf("MALFORMED_JSON")
	}
	out := make([]ConformanceResult, 0, len(vecs))
	for _, item := range vecs {
		m, ok := item.(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("MALFORMED_JSON")
		}
		id, _ := m["id"].(string)
		expected, _ := m["canonical"].(string)
		input, hasInput := m["input"]
		if id == "" || !hasInput {
			return nil, fmt.Errorf("MALFORMED_JSON")
		}
		computed, err := canonicalize(input)
		if err != nil {
			out = append(out, ConformanceResult{ID: id, OK: false, Expected: expected})
			continue
		}
		d, _ := digestObject(input)
		out = append(out, ConformanceResult{ID: id, OK: computed == expected, Computed: computed, Expected: expected, Digest: d})
	}
	return out, nil
}
