package httpapi

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/coreguard-global/coreguard/packages/verifier-go/internal/vfcg03"
	"github.com/coreguard-global/coreguard/packages/verifier-go/pkg/coreguard"
)

type VerifyRequest struct {
	ExpectedManifestSHA256 string            `json:"expectedManifestSha256"`
	RequireManifestPin     *bool             `json:"requireManifestPin"`
	Bundle                 *vfcg03.Bundle    `json:"bundle"`
	Files                  map[string]string `json:"files"` // base64
}

type ErrorResponse struct {
	OK     bool     `json:"ok"`
	Errors []string `json:"errors"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func decodeVerifyRequest(r *http.Request) (VerifyRequest, error) {
	var req VerifyRequest
	defer r.Body.Close()
	b, err := io.ReadAll(io.LimitReader(r.Body, 5<<20)) // 5MB reference limit
	if err != nil { return req, err }
	if len(strings.TrimSpace(string(b))) == 0 { return req, errors.New("empty body") }
	if err := json.Unmarshal(b, &req); err != nil { return req, err }
	return req, nil
}

func VerifyVFCG03Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, ErrorResponse{OK: false, Errors: []string{"method_not_allowed"}})
		return
	}
	req, err := decodeVerifyRequest(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{OK: false, Errors: []string{"invalid_json: " + err.Error()}})
		return
	}
	requirePin := true
	if req.RequireManifestPin != nil { requirePin = *req.RequireManifestPin }
	pin, err := coreguard.NormalizeManifestPin(req.ExpectedManifestSHA256)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{OK: false, Errors: []string{"invalid_manifest_pin"}})
		return
	}
	if req.Files == nil || len(req.Files) == 0 {
		writeJSON(w, http.StatusBadRequest, ErrorResponse{OK: false, Errors: []string{"files_missing"}})
		return
	}
	files := make(map[string][]byte, len(req.Files))
	for name, enc := range req.Files {
		raw, err := base64.StdEncoding.DecodeString(enc)
		if err != nil {
			// also try URL-safe / raw variants
			raw, err = base64.RawStdEncoding.DecodeString(enc)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, ErrorResponse{OK: false, Errors: []string{"file_not_base64: " + name}})
				return
			}
		}
		files[name] = raw
	}
	res := coreguard.VerifyVFCG03Files(coreguard.FileMapInput{Files: files, Bundle: req.Bundle}, coreguard.VerifyOptions{ExpectedManifestSHA256: pin, RequireManifestPin: requirePin})
	status := http.StatusOK
	if !res.OK {
		// fail-closed but still a deterministic verification response
		status = http.StatusOK
	}
	writeJSON(w, status, res)
}

func HealthHandler(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"service": "coreguard-verifier-reference",
		"mode":    "offline-reference",
		"endpoints": []string{"/healthz", "/v1/verify/vf-cg-03"},
		"notes": []string{
			"reference/offline verifier service; no live rail/authority integration",
			"MATCH is review input only; VERIFIED != SAFE",
		},
	})
}

func NewMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", HealthHandler)
	mux.HandleFunc("/v1/verify/vf-cg-03", VerifyVFCG03Handler)
	return mux
}
