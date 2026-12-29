package bootnet

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// Use the operator's real loaders without bundling or fetching them.
func benchmarkInputs(b *testing.B) Config {
	input := os.Getenv("HCB_BOOTNET_IPXE_DIR")
	if input == "" {
		b.Skip("set HCB_BOOTNET_IPXE_DIR to a directory containing undionly.kpxe and ipxe.efi")
	}
	var size int64
	pinned := func(path string) string {
		data, err := os.ReadFile(path)
		if err != nil {
			b.Fatal(err)
		}
		size += int64(len(data))
		return fmt.Sprintf("%x", sha256.Sum256(data))
	}
	c := example()
	c.BIOS, c.UEFI = filepath.Join(input, "undionly.kpxe"), filepath.Join(input, "ipxe.efi")
	c.BIOSHash, c.UEFIHash = pinned(c.BIOS), pinned(c.UEFI)
	b.ReportAllocs()
	b.SetBytes(size)
	return c
}

// BenchmarkCheckLoaders measures --check with both digest pins.
func BenchmarkCheckLoaders(b *testing.B) {
	c := benchmarkInputs(b)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		bundle, err := Prepare(c)
		if err != nil {
			b.Fatal(err)
		}
		if bundle.Checksums() == "" {
			b.Fatal("missing manifest")
		}
	}
}

// BenchmarkOfflineBundle also includes writing the full TFTP directory.
func BenchmarkOfflineBundle(b *testing.B) {
	c := benchmarkInputs(b)
	dest := filepath.Join(b.TempDir(), "bootnet")
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		bundle, err := Prepare(c)
		if err != nil {
			b.Fatal(err)
		}
		if err := bundle.Write(dest); err != nil {
			b.Fatal(err)
		}
		if bundle.Checksums() == "" {
			b.Fatal("missing manifest")
		}
		b.StopTimer()
		if err := os.RemoveAll(dest); err != nil {
			b.Fatal(err)
		}
		b.StartTimer()
	}
}
