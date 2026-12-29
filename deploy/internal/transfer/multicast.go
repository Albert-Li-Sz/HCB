package transfer

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"time"
)

// Send transmits one pass to the selected LAN. It has no client list and
// keeps only one stripe in memory. Start receivers before calling Send.
// The source must be a previously approved, immutable image.
func Send(ctx context.Context, src io.ReaderAt, cfg Sender) error {
	if err := Validate(cfg.Stream); err != nil {
		return err
	}
	if cfg.Stream.Group == "" || cfg.BytesPerSecond < 0 || src == nil {
		return errors.New("expected a multicast group, nonnegative rate and image reader")
	}
	if f, ok := src.(*os.File); ok {
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Size() != cfg.Stream.Size {
			return errors.New("expected a regular file of the approved size")
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	group, _ := netip.ParseAddrPort(cfg.Stream.Group)
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{})
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := configureSender(conn, cfg.Interface); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	return sendFrames(ctx, src, cfg, func(packet []byte) error {
		_, err := conn.WriteToUDPAddrPort(packet, group)
		if err != nil && ctx.Err() != nil {
			return ctx.Err()
		}
		return err
	})
}

func configureSender(conn *net.UDPConn, name string) error {
	var ip [4]byte
	if name != "" {
		nic, err := net.InterfaceByName(name)
		if err != nil {
			return err
		}
		addresses, err := nic.Addrs()
		if err != nil {
			return err
		}
		for _, addr := range addresses {
			if n, ok := addr.(*net.IPNet); ok && n.IP.To4() != nil {
				ip = [4]byte(n.IP.To4())
				break
			}
		}
		if ip == [4]byte{} {
			return errors.New("no IPv4 address on multicast interface")
		}
	}
	raw, err := conn.SyscallConn()
	if err != nil {
		return err
	}
	var sockErr error
	if err = raw.Control(func(fd uintptr) { sockErr = multicastOptions(fd, ip) }); err != nil {
		return err
	}
	return sockErr
}

func sendFrames(ctx context.Context, src io.ReaderAt, cfg Sender, send func([]byte) error) error {
	t := streamTag(cfg.Stream)
	buf := make([]byte, wireSize)
	data := make([]byte, stripeSize)
	parity := make([]byte, frameSize)
	h := sha256.New()
	p := newPacer(cfg.BytesPerSecond)
	o := observer{Progress: Progress{Total: cfg.Stream.Size}, report: cfg.Progress, wait: cfg.Wait}
	write := func(kind, seq uint32, payload []byte) error {
		if err := o.check(ctx, "multicast"); err != nil {
			return err
		}
		if err := p.charge(ctx, headerSize+len(payload)); err != nil {
			return err
		}
		return send(t.packet(buf, kind, seq, payload))
	}
	for o.Bytes < o.Total {
		if err := o.check(ctx, "multicast"); err != nil {
			return err
		}
		block := data[:min(stripeSize, o.Total-o.Bytes)]
		n, err := src.ReadAt(block, o.Bytes)
		if err != nil && err != io.EOF {
			return err
		}
		if n != len(block) {
			return io.ErrUnexpectedEOF
		}
		h.Write(block)
		start := uint32(o.Bytes / frameSize)
		clear(parity)
		for len(block) > 0 {
			frame := block[:min(frameSize, len(block))]
			subtle.XORBytes(parity, parity, frame)
			if err := write(dataFrame, uint32(o.Bytes/frameSize), frame); err != nil {
				return err
			}
			o.Bytes += int64(len(frame))
			o.Multicast = o.Bytes
			block = block[len(frame):]
		}
		if err := write(parityFrame, start, parity); err != nil {
			return err
		}
	}
	if hex.EncodeToString(h.Sum(nil)) != cfg.Stream.SHA256 {
		return ErrDigest
	}
	// Losing an end marker costs late clients a full idle interval.
	for i := 0; i < 3; i++ {
		if err := write(endFrame, count(o.Total), nil); err != nil {
			return err
		}
	}
	o.Verified = o.Total
	return o.check(ctx, "done")
}

func listen(ctx context.Context, dst *os.File, cfg Receiver, seen coverage, o *observer) error {
	group, _ := netip.ParseAddrPort(cfg.Stream.Group)
	var nic *net.Interface
	var err error
	if cfg.Interface != "" {
		nic, err = net.InterfaceByName(cfg.Interface)
		if err != nil {
			return nil // fall back to HTTP without trying another interface
		}
	}
	conn, err := net.ListenMulticastUDP("udp4", nic, net.UDPAddrFromAddrPort(group))
	if err != nil {
		return nil // even a NIC without multicast can use HTTP
	}
	defer conn.Close()
	_ = conn.SetReadBuffer(8 << 20) // best effort, capped by the host
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	if err := ctx.Err(); err != nil {
		return err
	}
	if cfg.OnJoin != nil {
		if err := cfg.OnJoin(); err != nil {
			return err
		}
	}
	t := streamTag(cfg.Stream)
	s := sink{dst: dst, seen: seen, progress: o}
	buf := make([]byte, wireSize+1) // distinguish oversized, truncated datagrams
	expiry := time.Now().Add(cfg.JoinTimeout)
	var poll time.Time
	for o.Bytes < o.Total {
		now := time.Now()
		if !now.Before(poll) {
			if err := o.check(ctx, "multicast"); err != nil {
				return err
			}
			// Time spent paused does not count against the join/idle budget.
			expiry = expiry.Add(time.Since(now))
			now = time.Now()
			poll = now.Add(500 * time.Millisecond)
			if expiry.Before(poll) {
				poll = expiry
			}
			if err := conn.SetReadDeadline(poll); err != nil {
				break
			}
		}
		if !now.Before(expiry) {
			break
		}
		n, _, err := conn.ReadFromUDPAddrPort(buf)
		if err != nil {
			if errors.Is(err, os.ErrDeadlineExceeded) {
				poll = time.Time{}
				continue
			}
			break
		}
		kind, seq, payload := t.decode(buf[:n], o.Total)
		if kind == 0 {
			continue
		}
		if kind == endFrame {
			break
		}
		accepted, err := s.accept(kind, seq, payload)
		if err != nil {
			return err
		}
		if accepted {
			expiry = time.Now().Add(cfg.IdleTimeout)
			if expiry.Before(poll) {
				// The first packet switches the longer join window to idle.
				poll = time.Time{}
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return s.flush()
}
