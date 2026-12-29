package clone

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
)

// Linux identifies mounted filesystems, swap and device nodes by device
// number. Paths alone miss aliases such as /dev/disk/by-uuid/*.
type block struct {
	path, dev   string
	number      int
	start, size int64
}

type hardware struct {
	Disk
	dev   string
	parts []block
}

type mount struct {
	dev, root, path, kind string
	readOnly              bool
}

type state struct {
	mounts []mount
	swap   map[string]bool
}

var (
	devNumber = regexp.MustCompile(`^[0-9]+:[0-9]+$`)
	unescape  = strings.NewReplacer("\\040", " ", "\\011", "\t", "\\012", "\n", "\\134", "\\")
)

func number(n uint64) string {
	major := n>>8&0xfff | n>>32&0xfffff000
	minor := n&0xff | n>>12&0xffffff00
	return fmt.Sprintf("%d:%d", major, minor)
}

func checkBlock(info os.FileInfo, dev string) error {
	if info.Mode()&os.ModeType != os.ModeDevice || number(uint64(info.Sys().(*syscall.Stat_t).Rdev)) != dev {
		return errors.New("device node does not match the kernel block inventory")
	}
	return nil
}

func deviceNumber(path string) (string, error) {
	info, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	s := info.Sys().(*syscall.Stat_t)
	if info.Mode()&os.ModeType == os.ModeDevice {
		return number(uint64(s.Rdev)), nil
	}
	return number(uint64(s.Dev)), nil
}

func readState() (state, error) {
	m, err := os.Open("/proc/self/mountinfo")
	if err != nil {
		return state{}, err
	}
	defer m.Close()
	s, err := os.Open("/proc/swaps")
	if err != nil {
		return state{}, err
	}
	defer s.Close()
	return parseState(m, s, deviceNumber)
}

func readOnly(opts string) bool { return strings.Contains(","+opts+",", ",ro,") }

func parseState(mounts, swaps io.Reader, resolve func(string) (string, error)) (state, error) {
	s := state{swap: make(map[string]bool)}
	scan := bufio.NewScanner(mounts)
	for scan.Scan() {
		pre, post, ok := strings.Cut(scan.Text(), " - ")
		a, b := strings.Fields(pre), strings.Fields(post)
		if !ok || len(a) < 6 || len(b) < 3 || !devNumber.MatchString(a[2]) {
			return state{}, errors.New("malformed kernel mount information")
		}
		s.mounts = append(s.mounts, mount{a[2], unescape.Replace(a[3]), unescape.Replace(a[4]), b[0], readOnly(a[5]) && readOnly(b[2])})
	}
	if err := scan.Err(); err != nil {
		return state{}, err
	}
	if len(s.mounts) == 0 {
		return state{}, errors.New("empty kernel mount information")
	}
	scan = bufio.NewScanner(swaps)
	if !scan.Scan() || !strings.HasPrefix(scan.Text(), "Filename") {
		return state{}, errors.New("missing kernel swap information")
	}
	for scan.Scan() {
		fields := strings.Fields(scan.Text())
		if len(fields) != 5 {
			return state{}, errors.New("malformed kernel swap information")
		}
		dev, err := resolve(unescape.Replace(fields[0]))
		if err != nil {
			return state{}, fmt.Errorf("identify active swap: %w", err)
		}
		s.swap[dev] = true
	}
	return s, scan.Err()
}

func (d hardware) owns(dev string) bool {
	if dev == d.dev {
		return true
	}
	for _, p := range d.parts {
		if p.dev == dev {
			return true
		}
	}
	return false
}

func (d hardware) idle(s state) bool {
	for _, m := range s.mounts {
		if d.owns(m.dev) {
			return false
		}
	}
	return true
}

func readValue(dir, name string) string {
	raw, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// sysfs expresses both start and size in units of 512 bytes, including on
// devices with a larger logical sector size.
func sysBytes(dir, name string) int64 {
	v, err := strconv.ParseInt(readValue(dir, name), 10, 64)
	if err != nil || v <= 0 || v > maxDisk/512 {
		return 0
	}
	return v * 512
}

func serialID(dir, udev, dev string) string {
	data := readValue(udev, "b"+dev)
	for _, line := range strings.Split(data, "\n") {
		if v, ok := strings.CutPrefix(line, "E:ID_SERIAL="); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	if v := readValue(dir, "device/serial"); v != "" {
		return v
	}
	return readValue(dir, "serial")
}

func freeBlock(dir, dev string, s state) bool {
	if !devNumber.MatchString(dev) || s.swap[dev] {
		return false
	}
	holders, err := os.ReadDir(filepath.Join(dir, "holders"))
	return err == nil && len(holders) == 0
}

func partitions(dir, name string, s state) ([]block, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var parts []block
	prefix := name
	if strings.HasPrefix(name, "nvme") {
		prefix += "p"
	}
	for _, v := range entries {
		remainder, ok := strings.CutPrefix(v.Name(), prefix)
		n, err := strconv.Atoi(remainder)
		if !ok || err != nil {
			continue
		}
		p := filepath.Join(dir, v.Name())
		dev := readValue(p, "dev")
		start, size := sysBytes(p, "start"), sysBytes(p, "size")
		if n <= 0 || readValue(p, "partition") != strconv.Itoa(n) || !freeBlock(p, dev, s) || start == 0 || size == 0 {
			return nil, errors.New("active or unknown partition")
		}
		parts = append(parts, block{"/dev/" + v.Name(), dev, n, start, size})
	}
	return parts, nil
}

// Exclude a serial repeated by any device, even if one of the devices has
// mounted partitions. Neither copy is safe to authorize by inventory.
func inventory(sys, udev string, s state) ([]hardware, error) {
	entries, err := os.ReadDir(sys)
	if err != nil {
		return nil, err
	}
	count := make(map[string]int)
	var candidates []hardware
	for _, entry := range entries {
		name := entry.Name()
		path := "/dev/" + name
		if !diskName.MatchString(path) {
			continue
		}
		dir := filepath.Join(sys, name)
		dev := readValue(dir, "dev")
		if !devNumber.MatchString(dev) {
			continue
		}
		serial := serialID(dir, udev, dev)
		count[serial]++
		size := sysBytes(dir, "size")
		sector, err := strconv.Atoi(readValue(dir, "queue/logical_block_size"))
		if err != nil || (sector != 512 && sector != 4096) || size%int64(sector) != 0 ||
			checkDisk(path, serial, size) != nil || readValue(dir, "ro") != "0" || readValue(dir, "removable") != "0" ||
			!freeBlock(dir, dev, s) {
			continue
		}
		parts, err := partitions(dir, name, s)
		if err != nil {
			continue
		}
		model := readValue(dir, "device/model")
		candidates = append(candidates, hardware{Disk{Name: path, Serial: serial, Model: model, Size: size, Sector: sector}, dev, parts})
	}
	var out []hardware
	for _, d := range candidates {
		if count[d.Serial] == 1 {
			out = append(out, d)
		}
	}
	return out, nil
}

func probe() ([]hardware, state, error) {
	s, err := readState()
	if err != nil {
		return nil, s, err
	}
	devices, err := inventory("/sys/block", "/run/udev/data", s)
	return devices, s, err
}

func disks() ([]Disk, error) {
	devices, s, err := probe()
	if err != nil {
		return nil, err
	}
	out := make([]Disk, 0, len(devices))
	for _, d := range devices {
		node, err := os.Lstat(d.Name)
		if err == nil && checkBlock(node, d.dev) == nil && d.idle(s) {
			out = append(out, d.Disk)
		}
	}
	return out, nil
}

func findDisk(name, serial string, size int64) (hardware, state, error) {
	devices, s, err := probe()
	if err != nil {
		return hardware{}, s, err
	}
	for _, d := range devices {
		if d.Name == name && d.Size == size && d.Serial == serial {
			node, err := os.Lstat(name)
			if err != nil {
				return hardware{}, s, err
			}
			if err := checkBlock(node, d.dev); err != nil {
				return hardware{}, s, err
			}
			return d, s, nil
		}
	}
	return hardware{}, s, errors.New("disk must be fixed, writable, uniquely identified, exact-size and free of holders and active swap")
}
