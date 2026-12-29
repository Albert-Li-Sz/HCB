package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// The Hydro process that owns the device starts one publisher per requested
// track, regardless of how many other Hydro workers have connected viewers.
type router struct {
	api     *webrtc.API
	mux     ice.UDPMux
	mu      sync.Mutex
	peers   map[string]*peer
	viewers int
	limit   int
	rx, tx  atomic.Uint64
	// Rebuild only when a publisher joins or leaves. A subscriber changes
	// the counters, not the sort order. Protected by mu.
	ordered       []*peer
	rosterVersion uint64
}
type peer struct {
	contest, device, stream, title, label string
	sourceJSON                            atomic.Pointer[[]byte] // immutable, encoded on the first panel sample
	rx, tx                                atomic.Uint64
	pc                                    *webrtc.PeerConnection
	parent                                *peer
	deadline                              time.Time
	answerReady                           bool
	pending                               []webrtc.ICECandidateInit
	video, audio                          *webrtc.TrackLocalStaticRTP
	ssrc                                  atomic.Uint32
	lastPLI                               atomic.Int64
	subscribers                           map[string]*peer // guarded by router.mu, allocated only when watched
	listeners                             atomic.Int64     // read on the RTP path without the router lock
}

type command struct {
	Op, ID, Source, SDP                   string
	Contest, Device, Stream, Title, Label string
	Audio                                 bool
	Candidate                             *webrtc.ICECandidateInit
	IDs                                   []string
}

const receiveMTU = 1500

func newRouter(addr string, max int) (*router, error) {
	var settings webrtc.SettingEngine
	settings.SetReceiveMTU(receiveMTU)
	settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	settings.SetICETimeouts(6*time.Second, 12*time.Second, 2*time.Second)
	if ip := os.Getenv("HCB_RELAY_PUBLIC_IP"); ip != "" {
		if net.ParseIP(ip).To4() == nil {
			return nil, errors.New("invalid public IPv4 address")
		}
		settings.SetNAT1To1IPs([]string{ip}, webrtc.ICECandidateTypeHost)
	} else if os.Getenv("HCB_RELAY_LOOPBACK") == "1" {
		settings.SetIncludeLoopbackCandidate(true)
	}
	a, err := net.ResolveUDPAddr("udp4", addr)
	if err != nil {
		return nil, err
	}
	// Binding a wildcard socket loses the destination IP on multihomed hosts.
	// Advertise and reply from the same address, one UDP socket per selected interface.
	opts := []ice.UDPMuxFromPortOption{
		ice.UDPMuxFromPortWithNetworks(ice.NetworkTypeUDP4),
		ice.UDPMuxFromPortWithReadBufferSize(16 << 20), ice.UDPMuxFromPortWithWriteBufferSize(16 << 20),
	}
	if os.Getenv("HCB_RELAY_LOOPBACK") == "1" || a.IP.IsLoopback() {
		opts = append(opts, ice.UDPMuxFromPortWithLoopback())
	}
	if len(a.IP) > 0 && !a.IP.IsUnspecified() {
		opts = append(opts, ice.UDPMuxFromPortWithIPFilter(func(ip net.IP) bool { return ip.Equal(a.IP) }))
	}
	mux, err := ice.NewMultiUDPMuxFromPort(a.Port, opts...)
	if err != nil {
		return nil, err
	}
	if len(mux.GetListenAddresses()) == 0 {
		mux.Close()
		return nil, errors.New("no matching ICE interface")
	}
	settings.SetICEUDPMux(mux)
	m := &webrtc.MediaEngine{}
	// No transcoding. Use the same negotiated codec for the upstream and all subscribers.
	for _, codec := range []webrtc.RTPCodecParameters{
		{RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000,
			RTCPFeedback: []webrtc.RTCPFeedback{{Type: "nack"}, {Type: "nack", Parameter: "pli"}, {Type: "ccm", Parameter: "fir"}}}, PayloadType: 96},
		{RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2, SDPFmtpLine: "minptime=10;useinbandfec=1"}, PayloadType: 111},
	} {
		kind := webrtc.RTPCodecTypeVideo
		if codec.PayloadType == 111 {
			kind = webrtc.RTPCodecTypeAudio
		}
		if err = m.RegisterCodec(codec, kind); err != nil {
			mux.Close()
			return nil, err
		}
	}
	i := &interceptor.Registry{}
	if err = webrtc.RegisterDefaultInterceptors(m, i); err != nil {
		mux.Close()
		return nil, err
	}
	return &router{api: webrtc.NewAPI(webrtc.WithMediaEngine(m), webrtc.WithInterceptorRegistry(i), webrtc.WithSettingEngine(settings)), mux: mux, peers: map[string]*peer{}, limit: max}, nil
}
func (p *peer) keyframe() {
	ssrc := p.ssrc.Load()
	if ssrc == 0 {
		return
	}
	last := p.lastPLI.Load()
	now := time.Now().UnixMilli()
	if now-last < 250 || !p.lastPLI.CompareAndSwap(last, now) {
		return
	}
	_ = p.pc.WriteRTCP([]rtcp.Packet{&rtcp.PictureLossIndication{MediaSSRC: ssrc}})
}

// Detach exactly this session and its subscribers under the same lock as lease
// renewal. Closing a peer can call back into the router and must happen after unlock.
func (r *router) detachLocked(id string, p *peer, dead []*peer) []*peer {
	delete(r.peers, id)
	dead = append(dead, p)
	if p.parent != nil {
		delete(p.parent.subscribers, id)
		p.parent.listeners.Add(-1)
		r.viewers--
		return dead
	}
	r.ordered = nil
	r.rosterVersion++
	r.rx.Add(p.rx.Load())
	r.tx.Add(p.tx.Load())
	for key, sub := range p.subscribers {
		delete(r.peers, key)
		dead = append(dead, sub)
	}
	r.viewers -= len(p.subscribers)
	p.subscribers = nil
	p.listeners.Store(0)
	return dead
}
func (r *router) remove(id string, owner *peer) {
	r.mu.Lock()
	p := r.peers[id]
	if p == nil || (owner != nil && owner != p) {
		r.mu.Unlock()
		return
	}
	dead := r.detachLocked(id, p, nil)
	r.mu.Unlock()
	for _, s := range dead {
		_ = s.pc.Close()
	}
}
func (r *router) sweep(now time.Time) {
	r.mu.Lock()
	var dead []*peer
	for id, s := range r.peers {
		if now.After(s.deadline) {
			dead = r.detachLocked(id, s, dead)
		}
	}
	r.mu.Unlock()
	for _, s := range dead {
		_ = s.pc.Close()
	}
}
func (r *router) count() (pub, sub int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.peers) - r.viewers, r.viewers
}
func (r *router) control(ctx context.Context, c command) (any, error) {
	if c.Op == "lease" {
		if len(c.IDs) > 4096 {
			return nil, errors.New("too many sessions")
		}
		missing := []string{}
		r.mu.Lock()
		deadline := time.Now().Add(35 * time.Second)
		for _, id := range c.IDs {
			if p := r.peers[id]; p != nil {
				p.deadline = deadline
			} else {
				missing = append(missing, id)
			}
		}
		r.mu.Unlock()
		return map[string]any{"missing": missing}, nil
	}
	if !validID(c.ID) {
		return nil, errors.New("invalid id")
	}
	switch c.Op {
	case "close":
		r.remove(c.ID, nil)
		return true, nil
	case "publish", "watch":
		return r.open(ctx, c)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	p := r.peers[c.ID]
	if p == nil {
		return nil, errors.New("session expired")
	}
	switch c.Op {
	case "answer":
		if p.parent != nil || p.answerReady {
			return nil, errors.New("no pending publisher")
		}
		if err := p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: c.SDP}); err != nil {
			return nil, err
		}
		p.answerReady = true
		for _, v := range p.pending {
			_ = p.pc.AddICECandidate(v)
		}
		p.pending = nil
	case "ice":
		if c.Candidate == nil {
			return true, nil
		}
		if !p.answerReady {
			if len(p.pending) < 64 {
				p.pending = append(p.pending, *c.Candidate)
			}
			return true, nil
		}
		if err := p.pc.AddICECandidate(*c.Candidate); err != nil {
			return nil, err
		}
	default:
		return nil, errors.New("invalid control operation")
	}
	return true, nil
}
func (r *router) open(ctx context.Context, c command) (reply any, err error) {
	pc, err := r.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	p := &peer{pc: pc, contest: c.Contest, device: c.Device, stream: c.Stream, title: c.Title, label: c.Label, deadline: time.Now().Add(35 * time.Second)}
	if c.Op == "publish" {
		p.video, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "video", c.ID)
		if c.Audio {
			p.audio, _ = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "audio", c.ID)
		}
	}
	r.mu.Lock()
	if len(r.peers) >= r.limit || r.peers[c.ID] != nil {
		r.mu.Unlock()
		pc.Close()
		return nil, errors.New("capacity or duplicate session")
	}
	if c.Op == "watch" {
		p.parent = r.peers[c.Source]
		if p.parent == nil || p.parent.parent != nil {
			r.mu.Unlock()
			pc.Close()
			return nil, errors.New("publisher unavailable")
		}
		if p.parent.subscribers == nil {
			p.parent.subscribers = make(map[string]*peer)
		}
		p.parent.subscribers[c.ID] = p
		p.parent.listeners.Add(1)
		r.viewers++
		p.answerReady = true
	} else {
		r.ordered = nil
		r.rosterVersion++
	}
	r.peers[c.ID] = p
	r.mu.Unlock()
	defer func() {
		if err != nil {
			r.remove(c.ID, p)
		}
	}()
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed || s == webrtc.PeerConnectionStateClosed {
			go r.remove(c.ID, p)
		}
		if s == webrtc.PeerConnectionStateConnected && p.parent != nil {
			p.parent.keyframe()
		}
	})
	var desc webrtc.SessionDescription
	if p.parent == nil {
		pc.OnTrack(func(in *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
			out := p.video
			if in.Kind() == webrtc.RTPCodecTypeAudio {
				out = p.audio
			} else {
				p.ssrc.Store(uint32(in.SSRC()))
			}
			if out == nil {
				return
			}
			// Each track is read serially. WriteRTP consumes the payload
			// synchronously, so the next read can reuse this track's buffer.
			buf := make([]byte, receiveMTU)
			var packet rtp.Packet
			for {
				n, _, e := in.Read(buf)
				if e != nil {
					return
				}
				p.rx.Add(uint64(n))
				listeners := p.listeners.Load()
				if listeners == 0 {
					continue
				}
				packet = rtp.Packet{}
				if packet.Unmarshal(buf[:n]) != nil {
					continue
				}
				packet.Extension = false
				packet.Extensions = nil
				if e = out.WriteRTP(&packet); e == nil {
					p.tx.Add(uint64(packet.MarshalSize()) * uint64(listeners))
				}
			}
		})
		for _, kind := range []webrtc.RTPCodecType{webrtc.RTPCodecTypeVideo, webrtc.RTPCodecTypeAudio} {
			if kind == webrtc.RTPCodecTypeAudio && !c.Audio {
				continue
			}
			if _, err = pc.AddTransceiverFromKind(kind, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
				return nil, err
			}
		}
		desc, err = pc.CreateOffer(nil)
	} else {
		if err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: c.SDP}); err != nil {
			return nil, err
		}
		for _, t := range []*webrtc.TrackLocalStaticRTP{p.parent.video, p.parent.audio} {
			if t == nil {
				continue
			}
			s, e := pc.AddTrack(t)
			if e != nil {
				return nil, e
			}
			go func() {
				for {
					packets, _, e := s.ReadRTCP()
					if e != nil {
						return
					}
					for _, v := range packets {
						switch v.(type) {
						case *rtcp.PictureLossIndication, *rtcp.FullIntraRequest:
							p.parent.keyframe()
						}
					}
				}
			}()
		}
		desc, err = pc.CreateAnswer(nil)
	}
	if err != nil {
		return nil, err
	}
	gather := webrtc.GatheringCompletePromise(pc)
	if err = pc.SetLocalDescription(desc); err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(4 * time.Second):
		return nil, fmt.Errorf("ICE timeout")
	case <-gather:
		d := pc.LocalDescription()
		if d == nil {
			return nil, errors.New("missing SDP")
		}
		return map[string]string{"sdp": d.SDP}, nil
	}
}
