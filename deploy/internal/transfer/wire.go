package transfer

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
	"math/bits"
)

// 1440 byte datagrams fit ordinary 1500 byte Ethernet paths without IP
// fragmentation. The header contains version, batch+image tag, frame number,
// kind and CRC32C. All integers are network byte order. The CRC catches
// transmission errors; only the plan's SHA-256 authorizes the finished file.
const (
	headerSize = 32
	frameSize  = 1408
	stripeSize = 64 * frameSize
	wireSize   = headerSize + frameSize

	dataFrame   = 1
	parityFrame = 2
	endFrame    = 3
)

var crcTable = crc32.MakeTable(crc32.Castagnoli)

type tag [20]byte

func streamTag(s Stream) tag {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%s:%d:%s", s.ID, s.Size, s.SHA256)))
	var t tag
	copy(t[:], "HCB1")
	copy(t[4:], sum[:16])
	return t
}

func checksum(b []byte) uint32 {
	return crc32.Update(crc32.Checksum(b[:28], crcTable), crcTable, b[headerSize:])
}

func (t tag) packet(buf []byte, kind, seq uint32, payload []byte) []byte {
	b := buf[:headerSize+len(payload)]
	copy(b, t[:])
	binary.BigEndian.PutUint32(b[20:], seq)
	binary.BigEndian.PutUint32(b[24:], kind)
	copy(b[headerSize:], payload)
	binary.BigEndian.PutUint32(b[28:], checksum(b))
	return b
}

func count(size int64) uint32 { return uint32((size + frameSize - 1) / frameSize) }

func (t tag) decode(b []byte, size int64) (kind, seq uint32, payload []byte) {
	if len(b) < headerSize || len(b) > wireSize || tag(b) != t || checksum(b) != binary.BigEndian.Uint32(b[28:]) {
		return 0, 0, nil
	}
	seq = binary.BigEndian.Uint32(b[20:])
	kind = binary.BigEndian.Uint32(b[24:])
	payload = b[headerSize:]
	n := int64(len(payload))
	switch kind {
	case dataFrame:
		if seq < count(size) && n == min(frameSize, size-int64(seq)*frameSize) {
			return kind, seq, payload
		}
	case parityFrame:
		if seq < count(size) && seq%64 == 0 && n == frameSize {
			return kind, seq, payload
		}
	case endFrame:
		if seq == count(size) && n == 0 {
			return kind, seq, payload
		}
	}
	return 0, 0, nil
}

// One bit per data frame, one uint64 per stripe. No per-loss allocations.
type coverage []uint64

func newCoverage(size int64) coverage {
	return make(coverage, (size+stripeSize-1)/stripeSize)
}

// gaps visits missing byte ranges in ascending order, excluding the end.
// Skip runs of good frames in a single word for near-complete images.
func (m coverage) gaps(size int64, fetch func(start, end int64) error) error {
	if m == nil {
		return fetch(0, size)
	}
	var start int64
	for word, valid := range m {
		for valid != 0 {
			first := bits.TrailingZeros64(valid)
			next := first + bits.TrailingZeros64(^(valid >> first))
			end := int64(word*64+first) * frameSize
			if start < end {
				if err := fetch(start, end); err != nil {
					return err
				}
			}
			start = int64(word*64+next) * frameSize
			valid = valid >> next << next
		}
	}
	if start < size {
		return fetch(start, size)
	}
	return nil
}

// Buffer a single stripe to combine up to 64 small random writes. A reordered
// packet for a previously flushed stripe can still fill its own hole directly.
type sink struct {
	dst      io.WriterAt
	seen     coverage
	progress *observer
	data     [stripeSize]byte
	index    uint32
	buffered bool
}

func (s *sink) flush() error {
	if !s.buffered {
		return nil
	}
	s.buffered = false
	off := int64(s.index) * stripeSize
	_, err := s.dst.WriteAt(s.data[:min(stripeSize, s.progress.Total-off)], off)
	return err
}

// accept only receives frames validated by decode. Duplicate packets never
// extend the idle deadline. One lost frame per stripe can be recovered locally
// with the sender's XOR parity. Further losses are left for HTTP repair.
func (s *sink) accept(kind, seq uint32, payload []byte) (bool, error) {
	group := seq / 64
	mask := s.seen[group]
	if kind == parityFrame {
		if mask != 0 && (!s.buffered || s.index != group) {
			return false, nil
		}
		n := min(uint32(64), count(s.progress.Total)-seq)
		missing := (uint64(1)<<n - 1) &^ mask
		if bits.OnesCount64(missing) != 1 {
			return false, nil
		}
		for i := uint32(0); i < n; i++ {
			if mask&(uint64(1)<<i) != 0 {
				subtle.XORBytes(payload, payload, s.data[i*frameSize:(i+1)*frameSize])
			}
		}
		seq += uint32(bits.TrailingZeros64(missing))
		payload = payload[:min(frameSize, s.progress.Total-int64(seq)*frameSize)]
	}
	bit := uint64(1) << (seq % 64)
	if mask&bit != 0 {
		return false, nil
	}
	if mask == 0 {
		if err := s.flush(); err != nil {
			return false, err
		}
		clear(s.data[:])
		s.index, s.buffered = group, true
	}
	if s.buffered && s.index == group {
		copy(s.data[seq%64*frameSize:], payload)
	} else if _, err := s.dst.WriteAt(payload, int64(seq)*frameSize); err != nil {
		return false, err
	}
	s.seen[group] |= bit
	s.progress.Multicast += int64(len(payload))
	s.progress.Bytes += int64(len(payload))
	return true, nil
}
