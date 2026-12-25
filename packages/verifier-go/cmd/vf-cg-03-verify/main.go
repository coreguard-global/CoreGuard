package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/coreguard-global/coreguard/packages/verifier-go/internal/vfcg03"
)

func main() {
	expected := flag.String("expected-manifest-sha256", "", "expected manifest sha256 pin")
	requirePin := flag.Bool("require-manifest-pin", false, "require external manifest pin")
	dir := flag.String("dir", ".", "fixture directory")
	flag.Parse()

	absDir, err := filepath.Abs(*dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "invalid dir:", err)
		os.Exit(2)
	}

	var bundle vfcg03.Bundle
	b, err := os.ReadFile(filepath.Join(absDir, "bundle.json"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "VF-CG-03: FAIL")
		fmt.Fprintln(os.Stderr, " - bundle unreadable:", err)
		os.Exit(1)
	}
	if err := json.Unmarshal(b, &bundle); err != nil {
		fmt.Fprintln(os.Stderr, "VF-CG-03: FAIL")
		fmt.Fprintln(os.Stderr, " - bundle invalid json:", err)
		os.Exit(1)
	}

	res := vfcg03.VerifyBundle(bundle, absDir, *expected, *requirePin)
	for _, c := range res.CaseResults {
		mark := "OK"
		if !c.OK { mark = "FAIL" }
		fmt.Printf("%s %s -> computed=%s/%s expected=%s/%s\n", mark, c.ID, c.Computed.Decision, c.Computed.Reason, c.Expected.Decision, c.Expected.Reason)
	}
	if !res.OK {
		fmt.Fprintln(os.Stderr, "VF-CG-03: FAIL")
		for _, e := range res.Errors {
			fmt.Fprintln(os.Stderr, " - "+e)
		}
		os.Exit(1)
	}
	fmt.Printf("VF-CG-03: OK (%d cases, decision computed independently)\n", res.CaseCount)
	fmt.Printf("Manifest SHA-256: %s\n", res.ManifestSHA256)
	if *expected == "" {
		fmt.Println("NOTE: no external manifest pin supplied (use --require-manifest-pin --expected-manifest-sha256 <sha256:...> for independent cross-verification).")
	}
}
