package model

import (
	"bytes"
	"crypto/x509"
	"encoding/pem"
	"errors"
)

// ParseDeployCA creates an isolated TLS trust pool for Deploy only. A PXE
// bundle can contain several public CA certificates but must never include
// a private key, a leaf certificate or arbitrary additional data.
func ParseDeployCA(data []byte) (*x509.CertPool, error) {
	invalid := errors.New("装机服务 CA 只接受不超过 1 MiB 的 PEM 格式 CA 公共证书")
	if len(data) > 1<<20 {
		return nil, invalid
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 {
		return nil, invalid
	}
	roots := x509.NewCertPool()
	for len(data) != 0 {
		if !bytes.HasPrefix(data, []byte("-----BEGIN CERTIFICATE-----")) {
			return nil, invalid
		}
		block, rest := pem.Decode(data)
		// pem.Decode can skip a malformed leading block. Require precisely
		// one header in the consumed segment so nothing is silently ignored.
		if block == nil || block.Type != "CERTIFICATE" || len(block.Headers) != 0 ||
			bytes.Count(data[:len(data)-len(rest)], []byte("-----BEGIN ")) != 1 {
			return nil, invalid
		}
		cert, err := x509.ParseCertificate(block.Bytes)
		if err != nil || !cert.IsCA {
			return nil, invalid
		}
		roots.AddCert(cert)
		data = bytes.TrimSpace(rest)
	}
	return roots, nil
}
