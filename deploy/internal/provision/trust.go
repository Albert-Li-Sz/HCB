package provision

import (
	"crypto/x509"
	"errors"
	"io/fs"
	"os"

	"hcb/deploy/internal/model"
)

const deployCAPath = private + "/deploy-ca.pem"

var errCA = errors.New("expected a public deployment CA bundle containing only valid PEM CA certificates")

// This trust is for the deployment controller only. Never add an installer
// CA to Ubuntu, Firefox, the Agent, or the Hydro reachability check.
type deployTrust struct{ pool *x509.CertPool }

func readCA(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !localOwner(info) {
		return nil, errCA
	}
	raw, err := readRegular(path, 1<<20)
	if err != nil {
		return nil, errCA
	}
	if _, err = model.ParseDeployCA(raw); err != nil {
		return nil, err
	}
	return raw, nil
}

func (t tree) trust() (deployTrust, error) {
	path, err := t.path(deployCAPath)
	if err != nil {
		return deployTrust{}, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return deployTrust{}, nil
	}
	if err != nil || !localOwner(info) || info.Mode().Perm() != 0600 {
		return deployTrust{}, errCA
	}
	raw, err := readRegular(path, 1<<20)
	if err != nil {
		return deployTrust{}, errCA
	}
	pool, err := model.ParseDeployCA(raw)
	return deployTrust{pool}, err
}
