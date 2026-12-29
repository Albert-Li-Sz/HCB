package clone

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testLayout() Layout {
	return Layout{
		Size: 1 << 30, Sector: 512, ID: "0e909891-9d2b-40e3-b00c-72e63ce8cce3",
		ESP:  Partition{1, 1 << 20, 64 << 20, "aa030353-b6a8-4baf-b55d-5df007c283cf", "F963-708B"},
		Root: Partition{2, 65 << 20, 192<<20 + 4096, "954f729a-e915-485c-aa05-cede8ee317a1", "1980f369-c202-4ad5-9ab4-6c88575b699c"},
	}
}

// Tiny synthetic filesystem headers exercise the cross-platform codec. The
// Linux integration test additionally uses real ext4, FAT32 and GPT tools.
func testHeader(p Partition, l Layout) []byte {
	first := make([]byte, 4096)
	if p == l.Root {
		sb := first[1024:]
		le.PutUint16(sb[56:], 0xef53)
		le.PutUint16(sb[58:], 1)
		le.PutUint32(sb[24:], 2)
		le.PutUint32(sb[4:], uint32(p.Size/4096))
		id, _ := hex.DecodeString(strings.ReplaceAll(p.UUID, "-", ""))
		copy(sb[104:], id)
	} else {
		le.PutUint32(first[67:], 0xf963708b)
		le.PutUint16(first[11:], uint16(l.Sector))
		le.PutUint32(first[32:], uint32(p.Size/int64(l.Sector)))
		copy(first[82:], "FAT32   ")
		le.PutUint16(first[510:], 0xaa55)
	}
	return first
}

func fixture(t testing.TB, variant byte) (Layout, map[Partition]source) {
	t.Helper()
	dir := t.TempDir()
	l := testLayout()
	files := make(map[Partition]source)
	for _, p := range l.partitions() {
		f, err := os.Create(filepath.Join(dir, p.UUID))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { f.Close() })
		if err := f.Truncate(p.Size); err != nil {
			t.Fatal(err)
		}
		header := testHeader(p, l)
		if p == l.Root {
			header[0] = variant
		}
		if _, err := f.WriteAt(header, 0); err != nil {
			t.Fatal(err)
		}
		if _, err := f.WriteAt([]byte("end"), p.Size-3); err != nil {
			t.Fatal(err)
		}
		files[p] = source{f, func(_ int64) (int64, error) { return p.Size - 3, nil }}
	}
	return l, files
}

func testArchive(t testing.TB, variant byte) (string, Manifest) {
	t.Helper()
	l, files := fixture(t, variant)
	var buf bytes.Buffer
	var seen int64
	m, err := writeArchive(context.Background(), &buf, l, files, func(done, total int64) {
		if done < seen || done > total || total != l.Size {
			t.Fatal("invalid progress")
		}
		seen = done
	})
	if err != nil {
		t.Fatal(err)
	}
	if seen != l.Size || m.Bytes != int64(buf.Len()) || m.Layout != l || m.SHA256 != fmt.Sprintf("%x", sha256.Sum256(buf.Bytes())) {
		t.Fatal("incorrect manifest or progress")
	}
	path := filepath.Join(t.TempDir(), "image.hcbimg")
	if err := os.WriteFile(path, buf.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return path, m
}

func TestInspectAndDeterminism(t *testing.T) {
	path, m := testArchive(t, 42)
	_, other := testArchive(t, 42)
	if m != other {
		t.Fatal("unstable digest")
	}
	if m.Bytes > 100<<10 {
		t.Fatalf("unexpected archive size for sparse input: %d", m.Bytes)
	}
	for _, sha := range []string{"", m.SHA256} {
		got, err := Inspect(context.Background(), path, sha)
		if err != nil || got != m {
			t.Fatalf("%v: %#v", err, got)
		}
	}
	for _, sha := range []string{" ", strings.ToUpper(m.SHA256), strings.Repeat("z", 64), strings.Repeat("d", 64)} {
		if _, err := Inspect(context.Background(), path, sha); err == nil {
			t.Fatal("accepted wrong digest")
		}
	}
	dir := t.TempDir()
	link := filepath.Join(dir, "link")
	if err := os.Symlink(path, link); err == nil {
		if _, err := Inspect(context.Background(), link, ""); err == nil {
			t.Fatal("accepted a symlink")
		}
	}
	if _, err := Inspect(context.Background(), dir, ""); err == nil {
		t.Fatal("accepted a directory")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Inspect(ctx, path, m.SHA256); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestMalformedImage(t *testing.T) {
	path, m := testArchive(t, 1)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	h := len(magic) + 4
	first := h + int(le.Uint32(data[len(magic):]))
	second := first + 12 + int(le.Uint32(data[first+8:]))
	reseal := func(b []byte) []byte {
		hash := sha256.Sum256(b[:len(b)-sha256.Size])
		copy(b[len(b)-sha256.Size:], hash[:])
		return b
	}
	cases := map[string]func([]byte) []byte{
		"bad magic":     func(b []byte) []byte { b[0] ^= 1; return reseal(b) },
		"huge metadata": func(b []byte) []byte { le.PutUint32(b[len(magic):], 1<<30); return reseal(b) },
		"unknown field": func(b []byte) []byte {
			extra := []byte(",\"host\":\"unexpected\"")
			le.PutUint32(b[len(magic):], uint32(first-h+len(extra)))
			return reseal(bytes.Join([][]byte{b[:first-1], extra, b[first-1:]}, nil))
		},
		"overlap":        func(b []byte) []byte { copy(b[second:], b[first:first+8]); return reseal(b) },
		"outside":        func(b []byte) []byte { le.PutUint64(b[first:], uint64(m.Size)); return reseal(b) },
		"misaligned":     func(b []byte) []byte { b[first]++; return reseal(b) },
		"huge extent":    func(b []byte) []byte { le.PutUint32(b[first+8:], maxFrame+1); return reseal(b) },
		"invalid gzip":   func(b []byte) []byte { b[first+12] ^= 1; return reseal(b) },
		"wrong gzip crc": func(b []byte) []byte { b[second-8] ^= 1; return reseal(b) },
		"trailing gzip data": func(b []byte) []byte {
			le.PutUint32(b[first+8:], uint32(second-first-11))
			return reseal(bytes.Join([][]byte{b[:second], {0}, b[second:]}, nil))
		},
		"missing esp start":  func(b []byte) []byte { return reseal(append(b[:first], b[second:]...)) },
		"bad checksum":       func(b []byte) []byte { b[len(b)-1] ^= 1; return b },
		"trailing bytes":     func(b []byte) []byte { return append(b, 1) },
		"truncated header":   func(b []byte) []byte { return b[:h-1] },
		"truncated body":     func(b []byte) []byte { return b[:second-1] },
		"truncated checksum": func(b []byte) []byte { return b[:len(b)-1] },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			b := mutate(bytes.Clone(data))
			if err := os.WriteFile(path, b, 0600); err != nil {
				t.Fatal(err)
			}
			if _, err := Inspect(context.Background(), path, ""); err == nil {
				t.Fatal("accepted malformed archive")
			}
		})
	}
}

func TestLayoutValidation(t *testing.T) {
	bad := []func(*Layout){
		func(l *Layout) { l.Sector = 1024 },
		func(l *Layout) { l.Size = 1 << 62 },
		func(l *Layout) { l.Size++ },
		func(l *Layout) { l.Root.Number = 129 },
		func(l *Layout) { l.ESP.Number = l.Root.Number },
		func(l *Layout) { l.ESP.Offset -= 4096 },
		func(l *Layout) { l.Root.Offset = l.ESP.Offset + 4096 },
		func(l *Layout) { l.Root.Size = l.Size - l.Root.Offset },
		func(l *Layout) { l.ESP.Size = 6 << 30 },
		func(l *Layout) { l.Root.UUID = l.Root.ID },
		func(l *Layout) { l.ESP.UUID = "12345678" },
		func(l *Layout) { l.ID = "00000000-0000-0000-0000-000000000000" },
	}
	for i, edit := range bad {
		l := testLayout()
		edit(&l)
		if l.validate() == nil {
			t.Errorf("bad layout %d", i)
		}
	}
	l := testLayout()
	for _, p := range l.partitions() {
		b := testHeader(p, l)
		if err := l.checkStart(p, b); err != nil {
			t.Fatal(err)
		}
		if err := l.checkStart(p, b[:200]); !errors.Is(err, io.ErrUnexpectedEOF) {
			t.Fatal(err)
		}
		b[67] ^= 1
		b[1024+104] ^= 1
		if err := l.checkStart(p, b); err == nil {
			t.Fatal("accepted wrong filesystem ID")
		}
	}
}

func TestWriteFailures(t *testing.T) {
	l, files := fixture(t, 1)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := writeArchive(ctx, io.Discard, l, files, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	ctx = context.Background()
	files[l.ESP] = source{files[l.ESP].ReaderAt, func(int64) (int64, error) { return 0, nil }}
	if _, err := writeArchive(ctx, io.Discard, l, files, nil); err == nil {
		t.Fatal("accepted a backwards extent")
	}
	files[l.ESP] = source{ReaderAt: bytes.NewReader(make([]byte, frameSize))}
	if _, err := writeArchive(ctx, io.Discard, l, files, nil); err == nil {
		t.Fatal("accepted missing superblock")
	}
	delete(files, l.ESP)
	if _, err := writeArchive(ctx, io.Discard, l, files, nil); err == nil {
		t.Fatal("accepted missing ESP")
	}
}

func FuzzLayout(f *testing.F) {
	b, _ := json.Marshal(testLayout())
	f.Add(b)
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) > 4096 {
			return
		}
		var l Layout
		if json.Unmarshal(data, &l) == nil && l.validate() == nil {
			a, b := l.table(true)
			if int64(len(a)) > l.partitions()[0].Offset || l.Size-int64(len(b)) < l.partitions()[1].Offset+l.partitions()[1].Size {
				t.Fatal("invalid layout admitted")
			}
		}
	})
}
