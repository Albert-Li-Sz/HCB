package desk

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"strings"
)

// Verify the transport and the plugin's file list before renaming a .part file.
// Never extract a path supplied by the server. Nested ZIPs are hashed as bytes.
func completeBundle(name string) bool {
	z, err := zip.OpenReader(name)
	if err != nil {
		return false
	}
	defer z.Close()
	// 10,000 manual boards plus fixed delivery files. Bound all decompressed reads
	// independently of the HTTP and on-disk budgets, including the two manifests.
	if len(z.File) > 10100 {
		return false
	}
	left := uint64(8 << 30)
	files := make(map[string]*zip.File, len(z.File))
	for _, f := range z.File {
		if !fs.ValidPath(f.Name) || strings.ContainsAny(f.Name, "\\\r\n:") || files[f.Name] != nil ||
			!f.Mode().IsRegular() || f.UncompressedSize64 > left {
			return false
		}
		left -= f.UncompressedSize64
		files[f.Name] = f
	}
	for _, key := range []string{"manifest.json", "SHA256SUMS", "成绩/快照.json", "成绩/CDP.zip", "成绩/主榜.csv", "成绩/全场获奖名单.csv"} {
		if files[key] == nil || files[key].UncompressedSize64 == 0 {
			return false
		}
	}

	small := func(f *zip.File, maxSize uint64) []byte {
		if f.UncompressedSize64 > maxSize {
			return nil
		}
		r, err := f.Open()
		if err != nil {
			return nil
		}
		defer r.Close()
		b, err := io.ReadAll(io.LimitReader(r, int64(f.UncompressedSize64)+1))
		if err != nil || uint64(len(b)) != f.UncompressedSize64 {
			return nil
		}
		return b
	}
	manifest := small(files["manifest.json"], 16<<20)
	var meta struct {
		Format int
		Files  []struct {
			Path, SHA256 string
			Bytes        uint64
		}
	}
	if json.Unmarshal(manifest, &meta) != nil || meta.Format != 1 || len(meta.Files)+2 != len(files) {
		return false
	}
	checksum := small(files["SHA256SUMS"], 2<<20)
	delete(files, "manifest.json")
	delete(files, "SHA256SUMS")
	digest := sha256.Sum256(manifest)
	expected := map[string]string{"manifest.json": hex.EncodeToString(digest[:])}
	buf := make([]byte, 128<<10)
	for _, entry := range meta.Files {
		f := files[entry.Path]
		if f == nil || f.UncompressedSize64 != entry.Bytes {
			return false
		}
		r, err := f.Open()
		if err != nil {
			return false
		}
		h := sha256.New()
		n, err := io.CopyBuffer(h, io.LimitReader(r, int64(entry.Bytes)+1), buf)
		closed := r.Close()
		if err != nil || closed != nil || uint64(n) != entry.Bytes || hex.EncodeToString(h.Sum(nil)) != entry.SHA256 {
			return false
		}
		delete(files, entry.Path)
		expected[entry.Path] = entry.SHA256
	}
	for line := range strings.SplitSeq(strings.TrimSuffix(string(checksum), "\n"), "\n") {
		hash, path, ok := strings.Cut(line, "  ")
		if !ok || len(hash) != sha256.Size*2 || expected[path] != hash {
			return false
		}
		delete(expected, path)
	}
	return len(expected) == 0
}
