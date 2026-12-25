package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/coreguard-global/coreguard/packages/verifier-go/internal/httpapi"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" { port = "8787" }
	addr := ":" + port
	srv := &http.Server{
		Addr:              addr,
		Handler:           httpapi.NewMux(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	fmt.Println("coreguard-verifier-reference listening on " + addr)
	fmt.Println("endpoints: GET /healthz, POST /v1/verify/vf-cg-03")
	log.Fatal(srv.ListenAndServe())
}
