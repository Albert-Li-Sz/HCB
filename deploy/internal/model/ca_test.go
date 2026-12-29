package model

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"testing"
	"time"
)

func testCertificate(t *testing.T, name string, ca bool) []byte {
	t.Helper()
	pub, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{
		SerialNumber: big.NewInt(42), Subject: pkix.Name{CommonName: name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		BasicConstraintsValid: true, IsCA: ca,
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, private)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

func TestParseDeployCA(t *testing.T) {
	a, b := testCertificate(t, "A", true), testCertificate(t, "B", true)
	leaf := testCertificate(t, "leaf", false)
	crlf := bytes.ReplaceAll(b, []byte("\n"), []byte("\r\n"))
	bundle := bytes.Join([][]byte{a, crlf}, []byte("\n"))
	got, err := ParseDeployCA(bundle)
	if err != nil {
		t.Fatal(err)
	}
	want := x509.NewCertPool()
	want.AppendCertsFromPEM(bundle)
	if !got.Equal(want) {
		t.Fatal("expected only the two deployment CA roots")
	}
	for name, data := range map[string][]byte{
		"empty": nil, "blank": []byte(" \n"), "leaf": leaf,
		"trailing leaf":                bytes.Join([][]byte{a, leaf}, nil),
		"text":                         bytes.Join([][]byte{[]byte("preamble\n"), a}, nil),
		"trailing":                     bytes.Join([][]byte{a, []byte("trailing")}, nil),
		"mixed key":                    bytes.Join([][]byte{a, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte("fixture")})}, nil),
		"headers":                      bytes.Replace(a, []byte("-----\n"), []byte("-----\nHeader: test\n\n"), 1),
		"invalid DER":                  pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: []byte("fixture")}),
		"malformed block before valid": bytes.Join([][]byte{[]byte("-----BEGIN CERTIFICATE-----\n?\n"), a}, nil),
		"oversize":                     bytes.Join([][]byte{a, bytes.Repeat([]byte(" "), 1<<20)}, nil),
	} {
		t.Run(name, func(t *testing.T) {
			if pool, err := ParseDeployCA(data); err == nil || pool != nil {
				t.Fatal("accepted invalid CA bundle")
			}
		})
	}
}
