package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDeploymentProvisionState(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0711); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "provision.state")
	if err := checkProvisionState(path); err != nil {
		t.Fatal("an unmanaged workstation must not need a provisioning file")
	}
	for _, data := range []string{"pending\n", "", "ready", "READY\n", "ready\nfailed\n", "private error", strings.Repeat("a", 4097)} {
		if err := os.WriteFile(path, []byte(data), 0644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, 0644); err != nil {
			t.Fatal(err)
		}
		if err := checkProvisionState(path); err == nil || strings.Contains(err.Error(), "private error") {
			t.Fatal("allowed an unfinished installation or reflected an untrusted state")
		}
	}
	if err := os.WriteFile(path, []byte("ready\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := checkProvisionState(path); (err == nil) != (os.Geteuid() == 0) {
		t.Fatal("only a root-owned, completed installation may proceed")
	}
	if err := os.Chmod(path, 0666); err != nil || checkProvisionState(path) == nil {
		t.Fatal("accepted a writable provisioning file", err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0777); err != nil || checkProvisionState(path) == nil {
		t.Fatal("accepted a writable provisioning directory", err)
	}
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+".copy"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".copy", path); err != nil || checkProvisionState(path) == nil {
		t.Fatal("followed a provisioning marker symlink", err)
	}
}

func TestSeatNetworkPeerCredential(t *testing.T) {
	path := filepath.Join(t.TempDir(), "control.sock")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err := listener.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	type message struct {
		line string
		err  error
	}
	result := make(chan message, 1)
	go func() {
		conn, err := listener.AcceptUnix()
		if err != nil {
			result <- message{err: err}
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
		line, err := bufio.NewReader(conn).ReadString('\n')
		if err == nil {
			_, err = io.WriteString(conn, "{\"state\":\"ready\"}\n")
		}
		result <- message{line, err}
	}()
	request := seatNetworkRequest{RoomKey: strings.Repeat("b", 64), DeviceID: deployTestDevice, Seat: "A-01",
		BindingRevision: strings.Repeat("c", 64), Guard: "ubuntu"}
	state := sendSeatNetwork(context.Background(), path, request)
	got := <-result
	if os.Geteuid() != 0 {
		if state != "denied" || got.line != "" || got.err != io.EOF {
			t.Fatal("did not reject non-root service before sending credentials")
		}
		return
	}
	var sent seatNetworkRequest
	if state != "ready" || got.err != nil || json.Unmarshal([]byte(got.line), &sent) != nil || sent != request {
		t.Fatal("did not verify the privileged service and assignment")
	}
}

func TestSeatNetworkMarker(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "seat-network.json")
	remote := roomRemote{api: newClient("https://hcb/d/arena"), tid: deployTestTid, siteID: "east"}
	if n, err := loadSeatNetworkMarker(path, remote); err != nil || n != nil {
		t.Fatal("manual install should not require a network helper")
	}
	raw, _ := json.Marshal(map[string]string{"server": remote.api.base, "siteId": remote.siteID, "tid": remote.tid})
	if err := os.WriteFile(path, raw, 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	n, err := loadSeatNetworkMarker(path, remote)
	if os.Geteuid() == 0 {
		if err != nil || n == nil {
			t.Fatal("refused a matching root-owned marker")
		}
	} else if err == nil || n != nil {
		t.Fatal("accepted an untrusted marker")
	}
	remote.siteID = "west"
	if _, err := loadSeatNetworkMarker(path, remote); err == nil {
		t.Fatal("ignored the marker's site")
	}
	remote.siteID = "east"
	if err := os.Chmod(path, 0666); err != nil {
		t.Fatal(err)
	}
	if _, err := loadSeatNetworkMarker(path, remote); err == nil {
		t.Fatal("accepted a writable marker")
	}
}
