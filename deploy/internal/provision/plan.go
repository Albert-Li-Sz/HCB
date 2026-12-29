package provision

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"hcb/deploy/internal/allocator"
	"hcb/deploy/internal/model"
)

// Assets are taken only from the trusted local boot environment. The
// controller has no API to supply a program, shell argument, or file path.
type Assets struct {
	PackageDir string
	CA         string
	Binary     string
	Clone      bool
}

var (
	hex24       = regexp.MustCompile(`^[a-f0-9]{24}$`)
	hex64       = regexp.MustCompile(`^[a-f0-9]{64}$`)
	batchID     = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	siteID      = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	areaID      = regexp.MustCompile(`^[A-Z0-9]{1,64}$`)
	seatID      = regexp.MustCompile(`^([A-Z0-9]{1,64})-(0[1-9]|[1-9][0-9]{1,15})$`)
	shortSeatID = regexp.MustCompile(`^([A-Z]{1,64})([1-9][0-9]{0,15})$`)
)

func validSeat(area, seat string) bool {
	if seat == "" {
		return true
	}
	f := seatID.FindStringSubmatch(seat)
	if f == nil {
		f = shortSeatID.FindStringSubmatch(seat)
	}
	if f == nil || f[1] != area {
		return false
	}
	_, err := strconv.ParseUint(f[2], 10, 53)
	return err == nil
}

func validScope(p model.Plan) error {
	if !hex24.MatchString(p.Tid) || strings.Trim(p.Tid, "0") == "" || !siteID.MatchString(p.SiteID) {
		return errors.New("invalid contest or site identifier")
	}
	return model.ValidateServer(p.Server, p.TrustedLAN)
}

func validNetwork(p model.Plan) error {
	mac, err := net.ParseMAC(p.MAC)
	if err != nil || len(mac) != 6 || mac[0]&1 != 0 || mac.String() == "00:00:00:00:00:00" || mac.String() != p.MAC ||
		p.MachineID != "PC-"+strings.ToUpper(strings.ReplaceAll(p.MAC, ":", "")) {
		return errors.New("MAC does not identify this workstation")
	}
	u, err := url.Parse(p.DeployURL)
	if err != nil || model.ValidateDeployURL(p.DeployURL, p.TrustedLAN) != nil || model.ValidateServer(p.Server, p.TrustedLAN) != nil {
		return errors.New("invalid or untrusted deployment endpoint")
	}
	if err := allocator.ValidateNetwork(p.Network); err != nil {
		return errors.New("invalid network assignment")
	}
	if p.Network.Mode == "static" {
		prefix, _ := netip.ParsePrefix(p.Network.Address)
		hydro, _ := url.Parse(p.Server)
		if prefix.Addr().String() == u.Hostname() || prefix.Addr().String() == hydro.Hostname() {
			return errors.New("workstation address conflicts with a server")
		}
	}
	return nil
}

func validProfile(p model.Plan) error {
	if err := validNetwork(p); err != nil {
		return err
	}
	if err := validScope(p); err != nil {
		return err
	}
	if allocator.ValidateHostname(p.Hostname) != nil || strings.EqualFold(p.Hostname, "hcb") || strings.EqualFold(p.Hostname, "localhost") {
		return errors.New("invalid workstation hostname")
	}
	if !batchID.MatchString(p.BatchID) || !areaID.MatchString(p.Area) || !validSeat(p.Area, p.Seat) {
		return errors.New("invalid batch, area or seat")
	}
	if p.SeatNetwork && (p.Network.Mode != "dhcp" || p.Seat != "") {
		return errors.New("dynamic seat mode requires DHCP and an unbound seat")
	}
	return nil
}

func validPlan(p model.Plan, check bool) error {
	if err := validProfile(p); err != nil {
		return err
	}
	if check && p.State == "approved" {
		if p.Credential != "" || p.Token != "" || p.ExpiresAt != 0 {
			return errors.New("unexpected credentials before claim")
		}
		return nil
	}
	if p.State != "installing" || !hex64.MatchString(p.Credential) {
		return errors.New("not an authorized installation")
	}
	if p.Token == "" {
		if p.SeatNetwork || p.ExpiresAt != 0 {
			return errors.New("missing Hydro enrollment token")
		}
	} else if !hex64.MatchString(p.Token) || p.Token == p.Credential || p.ExpiresAt <= time.Now().UnixMilli() {
		return errors.New("invalid or expired Hydro enrollment")
	}
	return nil
}

func loadPrivate(filename string) (model.Plan, error) {
	var p model.Plan
	info, err := os.Lstat(filename)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || runtime.GOOS == "linux" && os.Geteuid() == 0 && !trusted(info) {
		return p, errors.New("expected a private, root-owned plan file")
	}
	data, err := readRegular(filename, 65536)
	if err != nil {
		return p, errors.New("cannot read plan file")
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(&p) != nil || d.Decode(new(any)) != io.EOF {
		return model.Plan{}, errors.New("invalid plan JSON")
	}
	return p, nil
}

// ReadPlan accepts a file rather than command-line credentials or environment
// variables. Errors are deliberately independent of the confidential values.
func ReadPlan(filename string) (model.Plan, error) {
	return loadPrivate(filename)
}

// Check is intentionally pure Go: PXE calls this before authorizing a write,
// when no Ubuntu filesystem, Python, or systemd is available.
func Check(plan model.Plan, assets Assets) error {
	if err := validPlan(plan, true); err != nil {
		return err
	}
	want := "iso"
	if assets.Clone {
		want = "clone"
	}
	if plan.Image.Kind != want {
		return errors.New("image kind and staging mode disagree")
	}
	if assets.CA != "" {
		if !strings.HasPrefix(plan.DeployURL, "https://") {
			return errors.New("an explicit deployment CA requires HTTPS")
		}
		if _, err := readCA(assets.CA); err != nil {
			return err
		}
	}
	if err := checkELF(assets.Binary); err != nil {
		return errors.New("expected a trusted Linux amd64 hcb-provision executable")
	}
	canonical, err := filepath.EvalSymlinks(assets.PackageDir)
	if err != nil || runtime.GOOS == "linux" && canonical != assets.PackageDir {
		return errors.New("expected a canonical Agent package path")
	}
	dir, err := os.Lstat(assets.PackageDir)
	if err != nil || !dir.IsDir() || !localOwner(dir) {
		return errors.New("untrusted local Agent package directory")
	}
	if err := checkELF(filepath.Join(assets.PackageDir, "hcb-agent")); err != nil {
		return errors.New("expected a trusted Linux amd64 hcb-agent")
	}
	if !assets.Clone {
		st, err := os.Lstat(filepath.Join(assets.PackageDir, "install-contest-agent.py"))
		if err != nil || !localOwner(st) || !st.Mode().IsRegular() || st.Size() == 0 || st.Size() > 1<<20 {
			return errors.New("missing trusted Agent installer")
		}
	}
	return nil
}

func localOwner(st os.FileInfo) bool {
	return st.Mode().Perm()&0022 == 0 && (runtime.GOOS != "linux" || os.Geteuid() != 0 || trusted(st))
}

func checkELF(name string) error {
	invalid := errors.New("not a trusted amd64 executable")
	st, err := os.Lstat(name)
	if err != nil || !localOwner(st) || !st.Mode().IsRegular() || st.Size() < 64 || st.Size() > 128<<20 {
		return invalid
	}
	f, err := os.Open(name)
	if err != nil {
		return invalid
	}
	defer f.Close()
	var hdr [20]byte
	if _, err = io.ReadFull(f, hdr[:]); err != nil || string(hdr[:6]) != "\x7fELF\x02\x01" || string(hdr[18:]) != "\x3e\x00" {
		return invalid
	}
	return nil
}
