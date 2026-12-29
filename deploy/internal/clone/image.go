package clone

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
)

// HCBIMG1: magic, uint32 metadata length, canonical Layout JSON, sparse
// records [uint64 absolute byte offset, uint32 compressed length, gzip
// member], all-zero end record, then the SHA-256 of everything preceding it.
// Integers are little-endian. Empty spans are restored to zero. An external
// trusted SHA-256 pin covers the entire file, including its embedded digest.
const magic = "HCBIMG1\n"
const maxFrame = frameSize + (32 << 10)

type source struct {
	io.ReaderAt
	// nextData can skip large holes on sparse filesystems. A nil function
	// reads every extent. In either case zero-only frames are omitted.
	nextData func(offset int64) (int64, error)
}

func writeArchive(ctx context.Context, w io.Writer, l Layout, sources map[Partition]source, progress func(int64, int64)) (Manifest, error) {
	if err := l.validate(); err != nil {
		return Manifest{}, err
	}
	raw, err := json.Marshal(l)
	if err != nil {
		return Manifest{}, err
	}
	digest := sha256.New()
	out := io.MultiWriter(w, digest)
	head := le.AppendUint32([]byte(magic), uint32(len(raw)))
	if _, err := out.Write(append(head, raw...)); err != nil {
		return Manifest{}, err
	}
	size := int64(len(head) + len(raw))
	var chunk bytes.Buffer
	zw, err := gzip.NewWriterLevel(&chunk, gzip.BestSpeed)
	if err != nil {
		return Manifest{}, err
	}
	b := make([]byte, frameSize)
	var header [12]byte
	for _, p := range l.partitions() {
		src, ok := sources[p]
		if !ok || src.ReaderAt == nil {
			return Manifest{}, errors.New("missing input partition")
		}
		for off := int64(0); off < p.Size; off += frameSize {
			if err := ctx.Err(); err != nil {
				return Manifest{}, err
			}
			if off > 0 && src.nextData != nil {
				next, err := src.nextData(off)
				if err != nil {
					return Manifest{}, err
				}
				if next >= p.Size {
					break
				}
				if next < off {
					return Manifest{}, errors.New("non-monotonic source extent")
				}
				off = next - next%frameSize
			}
			if progress != nil {
				progress(p.Offset+off, l.Size)
			}
			data := b[:min(int64(len(b)), p.Size-off)]
			if n, err := src.ReadAt(data, off); err != nil {
				return Manifest{}, err
			} else if n != len(data) {
				return Manifest{}, io.ErrUnexpectedEOF
			}
			if off == 0 {
				if err := l.checkStart(p, data); err != nil {
					return Manifest{}, err
				}
			} else if zero(data) {
				continue
			}
			chunk.Reset()
			zw.Reset(&chunk)
			if _, err := zw.Write(data); err != nil {
				return Manifest{}, err
			}
			if err := zw.Close(); err != nil {
				return Manifest{}, err
			}
			size += int64(len(header) + chunk.Len())
			if size+12+sha256.Size > maxImage || chunk.Len() > maxFrame {
				return Manifest{}, errors.New("archive exceeds the supported deployment size")
			}
			le.PutUint64(header[:], uint64(p.Offset+off))
			le.PutUint32(header[8:], uint32(chunk.Len()))
			if _, err = out.Write(header[:]); err != nil {
				return Manifest{}, err
			}
			if _, err = out.Write(chunk.Bytes()); err != nil {
				return Manifest{}, err
			}
		}
	}
	clear(header[:])
	if _, err = out.Write(header[:]); err != nil {
		return Manifest{}, err
	}
	if _, err = out.Write(digest.Sum(nil)); err != nil {
		return Manifest{}, err
	}
	if progress != nil {
		progress(l.Size, l.Size)
	}
	return Manifest{Layout: l, SHA256: hex.EncodeToString(digest.Sum(nil)), Bytes: size + 12 + sha256.Size}, nil
}

// Compare against the prefix after checking the first byte. bytes.Equal
// uses the platform's vectorized comparison and does not allocate a zero slab.
func zero(p []byte) bool { return len(p) == 0 || p[0] == 0 && bytes.Equal(p[1:], p[:len(p)-1]) }

type record struct {
	layout Layout
	at     int64
	done   int64
	digest [sha256.Size]byte
	data   []byte // borrowed until the callback returns
}

func readArchive(ctx context.Context, f *os.File, expected string, apply func(record) error) (Manifest, error) {
	if expected != "" {
		if err := checkDigest(expected); err != nil {
			return Manifest{}, err
		}
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return Manifest{}, err
	}
	h := sha256.New()
	in := io.TeeReader(f, h)
	var head [len(magic) + 4]byte
	if _, err := io.ReadFull(in, head[:]); err != nil {
		return Manifest{}, err
	}
	n := le.Uint32(head[len(magic):])
	if string(head[:len(magic)]) != magic || n == 0 || n > 4096 {
		return Manifest{}, errors.New("not an HCBIMG1 workstation archive")
	}
	meta := make([]byte, n)
	if _, err := io.ReadFull(in, meta); err != nil {
		return Manifest{}, err
	}
	var l Layout
	if err := json.Unmarshal(meta, &l); err != nil {
		return Manifest{}, err
	}
	canonical, err := json.Marshal(l)
	if err != nil || !bytes.Equal(canonical, meta) {
		return Manifest{}, errors.New("image metadata is not canonical")
	}
	if err := l.validate(); err != nil {
		return Manifest{}, err
	}
	packed, raw := make([]byte, maxFrame), make([]byte, frameSize)
	var frame [12]byte
	var block bytes.Reader
	zr := new(gzip.Reader)
	parts := l.partitions()
	var started [2]bool
	var prevEnd int64
	done := int64(len(head) + len(meta))
	for {
		if err := ctx.Err(); err != nil {
			return Manifest{}, err
		}
		if _, err := io.ReadFull(in, frame[:]); err != nil {
			return Manifest{}, err
		}
		at, size := int64(le.Uint64(frame[:])), le.Uint32(frame[8:])
		done += int64(len(frame))
		if at == 0 && size == 0 {
			break
		}
		index := 0
		if at >= parts[1].Offset {
			index = 1
		}
		p := parts[index]
		if at < prevEnd || at < p.Offset || at >= p.Offset+p.Size || (at-p.Offset)%frameSize != 0 ||
			size == 0 || size > maxFrame || done+int64(size) > maxImage {
			return Manifest{}, errors.New("invalid or overlapping image extent")
		}
		compressed := packed[:size]
		if _, err := io.ReadFull(in, compressed); err != nil {
			return Manifest{}, err
		}
		done += int64(size)
		block.Reset(compressed)
		if err := zr.Reset(&block); err != nil {
			return Manifest{}, err
		}
		zr.Multistream(false)
		data := raw[:min(int64(len(raw)), p.Offset+p.Size-at)]
		if _, err := io.ReadFull(zr, data); err != nil {
			return Manifest{}, fmt.Errorf("extent %d: %w", at, err)
		}
		var extra [1]byte
		if n, err := zr.Read(extra[:]); err != io.EOF || n != 0 || block.Len() != 0 {
			return Manifest{}, errors.New("unexpected extent size, checksum or trailer")
		}
		if err := zr.Close(); err != nil {
			return Manifest{}, err
		}
		if at == p.Offset {
			if err := l.checkStart(p, data); err != nil {
				return Manifest{}, err
			}
			started[index] = true
		}
		if apply != nil {
			if err := apply(record{l, at, done, sha256.Sum256(compressed), data}); err != nil {
				return Manifest{}, err
			}
		}
		prevEnd = at + int64(len(data))
	}
	if !started[0] || !started[1] {
		return Manifest{}, errors.New("missing filesystem in image")
	}
	body := h.Sum(nil)
	var stored [sha256.Size]byte
	if _, err := io.ReadFull(in, stored[:]); err != nil {
		return Manifest{}, err
	}
	count := done + sha256.Size
	info, err := f.Stat()
	if err != nil || info.Size() != count || !bytes.Equal(body, stored[:]) {
		return Manifest{}, errors.New("archive size or embedded digest mismatch")
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if expected != "" && sum != expected {
		return Manifest{}, errors.New("image does not match approved SHA-256")
	}
	return Manifest{Layout: l, Bytes: count, SHA256: sum}, nil
}
