package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

func loadFixtureFiles(t *testing.T, dir string) map[string]string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil { t.Fatal(err) }
	out := map[string]string{}
	for _, e := range entries {
		if e.IsDir() { continue }
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil { t.Fatal(err) }
		out[e.Name()] = base64.StdEncoding.EncodeToString(b)
	}
	return out
}

func TestHealth(t *testing.T) {
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	NewMux().ServeHTTP(rr, req)
	if rr.Code != 200 { t.Fatalf("status=%d", rr.Code) }
	var body map[string]any
	if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil { t.Fatal(err) }
	if body["ok"] != true { t.Fatalf("expected ok") }
}

func TestVerifyVFCG03Handler_OK(t *testing.T) {
	dir := fixtureDir(t)
	payload := map[string]any{
		"expectedManifestSha256": "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c",
		"requireManifestPin": true,
		"files": loadFixtureFiles(t, dir),
	}
	b, _ := json.Marshal(payload)
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/verify/vf-cg-03", bytes.NewReader(b))
	NewMux().ServeHTTP(rr, req)
	if rr.Code != 200 { t.Fatalf("status=%d body=%s", rr.Code, rr.Body.String()) }
	var res map[string]any
	if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil { t.Fatal(err) }
	if res["ok"] != true { t.Fatalf("expected ok, got %v", res) }
	if res["caseCount"].(float64) != 10 { t.Fatalf("expected 10 cases") }
}

func TestVerifyVFCG03Handler_FailClosed(t *testing.T) {
	dir := fixtureDir(t)
	files := loadFixtureFiles(t, dir)
	files["authority-active.json"] = base64.StdEncoding.EncodeToString([]byte(`{"tampered":true}`))
	payload := map[string]any{
		"expectedManifestSha256": "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c",
		"requireManifestPin": true,
		"files": files,
	}
	b, _ := json.Marshal(payload)
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/verify/vf-cg-03", bytes.NewReader(b))
	NewMux().ServeHTTP(rr, req)
	var res map[string]any
	_ = json.Unmarshal(rr.Body.Bytes(), &res)
	if res["ok"] == true { t.Fatalf("expected fail closed") }
}

func TestVerifyVFCG03Handler_BadRequests(t *testing.T) {
	mux := NewMux()
	// wrong method
	rr := httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/v1/verify/vf-cg-03", nil))
	if rr.Code != 405 { t.Fatalf("expected 405 got %d", rr.Code) }

	// bad json
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/v1/verify/vf-cg-03", bytes.NewReader([]byte("{"))))
	if rr.Code != 400 { t.Fatalf("expected 400 got %d", rr.Code) }

	// missing files
	b, _ := json.Marshal(map[string]any{"requireManifestPin": true})
	rr = httptest.NewRecorder()
	mux.ServeHTTP(rr, httptest.NewRequest(http.MethodPost, "/v1/verify/vf-cg-03", bytes.NewReader(b)))
	if rr.Code != 400 { t.Fatalf("expected 400 got %d", rr.Code) }
}
