package seatnetwork

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestDeployOnlyCA(t *testing.T) {
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(42), BasicConstraintsValid: true, IsCA: true,
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)},
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, private)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/hcb-agent/room" {
			t.Error("sent Hydro credentials to server trusted only for Deploy")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	srv.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: private}}, MinVersion: tls.VersionTLS12}
	srv.Config.ErrorLog = log.New(io.Discard, "", 0)
	srv.StartTLS()
	defer srv.Close()
	f := newFixture(t)
	f.DeployURL, f.Server = srv.URL, srv.URL
	f.client = direct
	if pool, err := deployRoots(f.root, f.DeployURL); err != nil || pool != nil {
		t.Fatal("unexpected custom CA")
	}
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	if err := write(f.root, deployCAFile, ca, 0600); err != nil {
		t.Fatal(err)
	}
	f.deployRoots, err = deployRoots(f.root, f.DeployURL)
	if err != nil {
		t.Fatal(err)
	}
	if f.deploy(context.Background(), "/seat/confirm", "", nil, nil) != ready {
		t.Fatal("valid custom Deploy TLS certificate rejected")
	}
	if f.verify(context.Background(), f.req, "", false) != failed {
		t.Fatal("unexpected trust for Hydro")
	}
	if _, err := deployRoots(f.root, "http://10.0.0.1"); err == nil {
		t.Fatal("custom CA silently downgraded to HTTP")
	}
	if err := os.Chmod(filepath.Join(f.root, deployCAFile), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := deployRoots(f.root, f.DeployURL); err == nil {
		t.Fatal("loaded invalid CA file permissions")
	}
}
