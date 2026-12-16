package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

func TestSFU(t *testing.T) {
	t.Setenv("HCB_RELAY_LOOPBACK", "1")
	t.Setenv("HCB_RELAY_PUBLIC_IP", "")
	publishers, fanout, seconds := 1, 2, 1
	if os.Getenv("HCB_LOAD") == "1" {
		publishers = number("PUBLISHERS", 20)
		fanout = number("FANOUT", 1)
		seconds = number("SECONDS", 10)
	}
	r, e := newRouter(":0", 4096)
	if e != nil {
		t.Fatal(e)
	}
	defer r.mux.Close()
	defer r.sweep(time.Now().Add(time.Hour))
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(seconds+15)*time.Second)
	defer cancel()
	started := time.Now()
	var ready, received atomic.Int64
	var pcs sync.Map
	defer func() { pcs.Range(func(pc, v any) bool { _ = pc.(*webrtc.PeerConnection).Close(); return true }) }()
	type upload struct {
		track *webrtc.TrackLocalStaticRTP
		seq   uint16
	}
	streams := make([]upload, publishers)
	counters := make([]atomic.Int64, publishers*fanout)
	var wg sync.WaitGroup
	create := func(id int) error {
		settings := webrtc.SettingEngine{}
		settings.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
		settings.SetIncludeLoopbackCandidate(true)
		api := webrtc.NewAPI(webrtc.WithSettingEngine(settings))
		publisher := fmt.Sprintf("%032x", id+1)
		reply, err := r.control(ctx, command{Op: "publish", ID: publisher})
		if err != nil {
			return err
		}
		pc, err := api.NewPeerConnection(webrtc.Configuration{})
		if err != nil {
			return err
		}
		pcs.Store(pc, true)
		track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}, "screen", publisher)
		if err != nil {
			return err
		}
		if err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: reply.(map[string]string)["sdp"]}); err != nil {
			return err
		}
		if _, err = pc.AddTrack(track); err != nil {
			return err
		}
		answer, err := pc.CreateAnswer(nil)
		if err != nil {
			return err
		}
		gather := webrtc.GatheringCompletePromise(pc)
		if err = pc.SetLocalDescription(answer); err != nil {
			return err
		}
		<-gather
		if _, err = r.control(ctx, command{Op: "answer", ID: publisher, SDP: pc.LocalDescription().SDP}); err != nil {
			return err
		}
		streams[id] = upload{track, 1}
		for n := range fanout {
			idx := id*fanout + n
			player, err := api.NewPeerConnection(webrtc.Configuration{})
			if err != nil {
				return err
			}
			pcs.Store(player, true)
			if _, err = player.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
				return err
			}
			player.OnTrack(func(in *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
				first := true
				seen := make(map[uint16]bool)
				for {
					packet, _, e := in.ReadRTP()
					if e != nil {
						return
					}
					if len(packet.Payload) != 1100 || int(packet.Payload[1]) != id%256 {
						t.Errorf("crossed stream %d", id)
						return
					}
					if first {
						ready.Add(1)
						first = false
					}
					if packet.Payload[2] == 1 && !seen[packet.SequenceNumber] {
						seen[packet.SequenceNumber] = true
						counters[idx].Add(1)
						received.Add(1)
					}
				}
			})
			offer, err := player.CreateOffer(nil)
			if err != nil {
				return err
			}
			gather = webrtc.GatheringCompletePromise(player)
			if err = player.SetLocalDescription(offer); err != nil {
				return err
			}
			<-gather
			reply, err = r.control(ctx, command{Op: "watch", ID: fmt.Sprintf("%032x", 10000+idx), Source: publisher, SDP: player.LocalDescription().SDP})
			if err != nil {
				return err
			}
			if err = player.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: reply.(map[string]string)["sdp"]}); err != nil {
				return err
			}
		}
		return nil
	}
	for i := range publishers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := create(i); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if t.Failed() {
		return
	}
	send := func(measure bool) {
		for i := range streams {
			v := &streams[i]
			payload := make([]byte, 1100)
			payload[1] = byte(i)
			if measure {
				payload[2] = 1
			}
			err := v.track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, PayloadType: 96, SequenceNumber: v.seq, Timestamp: uint32(v.seq) * 750, SSRC: uint32(i + 1), Marker: true}, Payload: payload})
			if err != nil {
				t.Fatal(err)
			}
			v.seq++
		}
	}
	tick := time.NewTicker(time.Second / 120)
	defer tick.Stop()
	for ready.Load() < int64(len(counters)) {
		select {
		case <-ctx.Done():
			r.mu.Lock()
			for id, p := range r.peers {
				t.Logf("id=%s pub=%t state=%s ice=%s ssrc=%d", id, p.parent == nil, p.pc.ConnectionState(), p.pc.ICEConnectionState(), p.ssrc.Load())
			}
			r.mu.Unlock()
			t.Fatalf("only %d/%d readers ready", ready.Load(), len(counters))
		case <-tick.C:
			send(false)
		}
	}
	setup := time.Since(started)
	base := received.Load()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	start := time.Now()
	for range seconds * 120 {
		<-tick.C
		send(true)
	}
	elapsed := time.Since(start)
	time.Sleep(100 * time.Millisecond)
	got := received.Load() - base
	want := int64(seconds * 120 * len(counters))
	runtime.ReadMemStats(&after)
	t.Logf("whole-process allocation during transmission: bytes=%d allocations=%d GCs=%d", after.TotalAlloc-before.TotalAlloc, after.Mallocs-before.Mallocs, after.NumGC-before.NumGC)
	t.Logf("publishers=%d viewers=%d setup=%s media=%s packets=%d/%d payload=%.1f Mbps", publishers, len(counters), setup, elapsed, got, want, float64(got)*1100*8/elapsed.Seconds()/1e6)
	if got*100 < want*99 {
		t.Fatal("packet delivery below 99%")
	}
	for n := range counters {
		if counters[n].Load() < int64(seconds*120)*95/100 {
			t.Fatal("starved subscriber")
		}
	}
	if a, b := r.count(); a != publishers || b != len(counters) {
		t.Fatalf("wrong live counts: publishers=%d viewers=%d", a, b)
	}
	// A failed negotiation must not leave a phantom subscriber in the index.
	first := fmt.Sprintf("%032x", 1)
	if _, err := r.control(ctx, command{Op: "watch", ID: fmt.Sprintf("%032x", 9999), Source: first, SDP: "bad"}); err == nil {
		t.Fatal("accepted invalid offer")
	}
	viewer := fmt.Sprintf("%032x", 10000)
	r.remove(viewer, nil)
	r.remove(viewer, nil)
	if a, b := r.count(); a != publishers || b != len(counters)-1 {
		t.Fatalf("wrong counts after viewer disconnect: %d/%d", a, b)
	}
	r.remove(first, nil)
	if a, b := r.count(); a != publishers-1 || b != (publishers-1)*fanout {
		t.Fatalf("publisher removal crossed streams: %d/%d", a, b)
	}
	r.sweep(time.Now().Add(time.Minute))
	if a, b := r.count(); a+b != 0 {
		t.Fatal("peer leaked")
	}
}

func TestRenewedSessionSurvivesSweepAndStaleCallback(t *testing.T) {
	now := time.Now()
	current := &peer{deadline: now.Add(-time.Minute)}
	r := &router{peers: map[string]*peer{"live": current}}
	reply, err := r.control(context.Background(), command{Op: "lease", IDs: []string{"live", "gone"}})
	result, _ := reply.(map[string]any)
	missing, _ := result["missing"].([]string)
	if err != nil || len(missing) != 1 || missing[0] != "gone" {
		t.Fatalf("unexpected renewal result: %v %v", reply, err)
	}
	r.remove("live", &peer{})
	r.sweep(now)
	if r.peers["live"] != current || !current.deadline.After(now) {
		t.Fatal("lost the renewed session")
	}
}
