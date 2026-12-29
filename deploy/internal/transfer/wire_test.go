package transfer

import (
	"bytes"
	"context"
	"math/rand"
	"strings"
	"testing"
)

func TestStreamValidation(t *testing.T) {
	_, image := fixture(1)
	image.Group = "239.200.100.1:7312"
	image.Size = MaxImageSize
	if err := Validate(image); err != nil {
		t.Fatal(err)
	}
	if int64(count(image.Size))*frameSize < image.Size || len(newCoverage(image.Size))*8 > 24<<20 {
		t.Fatal("frame count overflow or unbounded tracking memory")
	}
	for _, group := range []string{"127.0.0.1:123", "224.0.0.1:123", "239.1.2.3:0", "[ff02::1]:123", "localhost:123"} {
		bad := image
		bad.Group = group
		if Validate(bad) == nil {
			t.Fatalf("invalid multicast destination %q accepted", group)
		}
	}
	for _, edit := range []func(*Stream){
		func(s *Stream) { s.Size++ },
		func(s *Stream) { s.Size = 0 },
		func(s *Stream) { s.ID = "" },
		func(s *Stream) { s.ID = strings.Repeat("x", 257) },
		func(s *Stream) { s.SHA256 = strings.Repeat("z", 64) },
		func(s *Stream) { s.SHA256 = "" },
	} {
		bad := image
		edit(&bad)
		if Validate(bad) == nil {
			t.Fatalf("invalid descriptor accepted: %+v", bad)
		}
	}
}

func TestForeignAndMalformedPackets(t *testing.T) {
	_, stream := fixture(frameSize + 2)
	key := streamTag(stream)
	other := stream
	other.ID += "-other"
	frame := func(tag tag, kind, seq uint32, n int) []byte {
		return tag.packet(make([]byte, headerSize+n), kind, seq, make([]byte, n))
	}
	damaged := frame(key, dataFrame, 0, frameSize)
	damaged[len(damaged)-1]++
	for i, packet := range [][]byte{
		nil, damaged, frame(streamTag(other), dataFrame, 0, frameSize),
		frame(key, dataFrame, 0, frameSize+1),
		frame(key, dataFrame, 0, frameSize-1),
		frame(key, dataFrame, 1, 3),
		frame(key, dataFrame, 2, 0),
		frame(key, dataFrame, ^uint32(0), frameSize),
		frame(key, parityFrame, 1, frameSize),
		frame(key, parityFrame, 0, 2),
		frame(key, endFrame, 1, 0),
		frame(key, endFrame, 2, 1),
		frame(key, 99, 1, 2),
	} {
		if kind, _, _ := key.decode(packet, stream.Size); kind != 0 {
			t.Fatalf("invalid packet %d accepted", i)
		}
	}
}

type imageBuffer []byte

func (b imageBuffer) WriteAt(p []byte, off int64) (int, error) {
	return copy(b[off:off+int64(len(p))], p), nil
}

// Check coverage independently of UDP timing. In particular, every byte must
// come from either one accepted packet or one gap, including partial tails.
func TestReorderedDelivery(t *testing.T) {
	rng := rand.New(rand.NewSource(383))
	for _, size := range []int{1, frameSize - 1, frameSize, frameSize + 1, stripeSize - 1, stripeSize, stripeSize + 1, stripeSize*3 + 7119} {
		data, stream := fixture(size)
		var packets [][]byte
		err := sendFrames(context.Background(), bytes.NewReader(data), Sender{Stream: stream}, func(b []byte) error {
			packets = append(packets, bytes.Clone(b))
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		for trial := 0; trial < 16; trial++ {
			dst := make(imageBuffer, size)
			o := &observer{Progress: Progress{Total: stream.Size}}
			s := sink{dst: dst, progress: o, seen: newCoverage(stream.Size)}
			key := streamTag(stream)
			for _, i := range rng.Perm(len(packets)) {
				for n := rng.Intn(4); n > 0; n-- {
					kind, seq, payload := key.decode(bytes.Clone(packets[i]), stream.Size)
					if kind == endFrame {
						continue
					}
					if kind == 0 {
						t.Fatal("sender produced an invalid packet")
					}
					if _, err := s.accept(kind, seq, payload); err != nil {
						t.Fatal(err)
					}
				}
			}
			if err := s.flush(); err != nil {
				t.Fatal(err)
			}
			var prev, repaired int64
			err := s.seen.gaps(stream.Size, func(start, end int64) error {
				if start < prev || start >= end || end > stream.Size {
					t.Fatalf("bad gap [%d,%d) after %d, size %d", start, end, prev, size)
				}
				copy(dst[start:end], data[start:end])
				repaired += end - start
				prev = end
				return nil
			})
			if err != nil || repaired+o.Multicast != stream.Size || !bytes.Equal(dst, data) {
				t.Fatalf("size %d trial %d: multicast %d repaired %d: %v", size, trial, o.Multicast, repaired, err)
			}
		}
	}
}
