package labremote

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pkg/sftp"
)

func mockSFTP(t *testing.T) *sftpFS {
	t.Helper()
	clientSide, serverSide := net.Pipe()
	server, err := sftp.NewServer(serverSide, sftp.WithServerWorkingDirectory(filepath.ToSlash(t.TempDir())))
	if err != nil {
		_ = clientSide.Close()
		_ = serverSide.Close()
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = server.Serve()
		_ = server.Close()
	}()
	t.Cleanup(func() {
		_ = clientSide.Close()
		_ = serverSide.Close()
		<-done
	})
	client, err := sftp.NewClientPipe(clientSide, clientSide)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return &sftpFS{client}
}

func openLocalFS(t *testing.T, name string) localFS {
	t.Helper()
	root, err := os.OpenRoot(name)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	return localFS{root}
}

func TestSFTPDirectoryRoundTripAndConflict(t *testing.T) {
	sourceDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(sourceDir, "材料", "空目录"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sourceDir, "材料", "说明 一.txt"), []byte("school lab"), 0600); err != nil {
		t.Fatal(err)
	}
	remote := mockSFTP(t)
	source := openLocalFS(t, sourceDir)
	up := copyAsset(t.Context(), "LAB-A", source, "材料", remote, "资料", false)
	if up.Status != "ok" || up.Bytes != 10 {
		t.Fatalf("upload %+v", up)
	}
	conflict := copyAsset(t.Context(), "LAB-A", source, "材料", remote, "资料", true)
	if conflict.Code != "destination_exists" {
		t.Fatalf("directory was not protected from overwrite: %+v", conflict)
	}

	downloadDir := t.TempDir()
	for _, asset := range []Asset{
		{ID: "LAB-A", Room: "东楼 201", Seat: "A-01"},
		{ID: "LAB-B", Room: "西楼 202", Seat: "A-01"},
	} {
		req := TransferRequest{Direction: "download", LocalPath: downloadDir, RemotePath: "/资料", Contest: "contest-123"}
		local, name, fullPath, err := localTransferPaths(asset, req)
		if err != nil {
			t.Fatal(err)
		}
		down := copyAsset(t.Context(), asset.ID, remote, "资料", localFS{local}, name, false)
		_ = local.Close()
		if down.Status != "ok" || down.Bytes != 10 {
			t.Fatalf("download %+v", down)
		}
		want := filepath.Join(downloadDir, "contest-123", asset.Room, asset.Seat, "device-"+asset.ID, "资料")
		if fullPath != want {
			t.Fatalf("download path %q, want %q", fullPath, want)
		}
		data, err := os.ReadFile(filepath.Join(want, "说明 一.txt"))
		if err != nil || string(data) != "school lab" {
			t.Fatalf("contents %q, error %v", data, err)
		}
		if _, err := os.Stat(filepath.Join(fullPath, "空目录")); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDownloadGroupingHasSafeDistinctComponents(t *testing.T) {
	const fallback = "未分机房"
	long := strings.Repeat("机房", 100)
	labels := []string{"../../东楼", `..\东楼`, "CON", "COM1.txt", "东楼\x00", long}
	seen := map[string]bool{}
	for _, label := range labels {
		name := downloadGroup(label, fallback)
		if !validName(name) || len(name) > 97 || seen[name] || name != downloadGroup(label, fallback) {
			t.Fatalf("unsafe, duplicate or unstable grouping for %q: %q", label, name)
		}
		seen[name] = true
	}
	if name := downloadGroup(" ", fallback); name != fallback {
		t.Fatalf("empty label used %q", name)
	}
	root := t.TempDir()
	asset := Asset{ID: "LAB-A", Room: "../../东楼", Seat: `C:\机位`}
	req := TransferRequest{Direction: "download", LocalPath: root, RemotePath: "/log.txt", Contest: "../../外部"}
	folder, _, fullPath, err := localTransferPaths(asset, req)
	if err != nil {
		t.Fatal(err)
	}
	_ = folder.Close()
	rel, err := filepath.Rel(root, fullPath)
	if err != nil || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || len(strings.Split(rel, string(filepath.Separator))) != 5 {
		t.Fatalf("grouping escaped the selected directory or changed its depth: %q, %v", rel, err)
	}
	req.Contest = ""
	folder, _, fullPath, err = localTransferPaths(asset, req)
	if err != nil {
		t.Fatal(err)
	}
	_ = folder.Close()
	if want := filepath.Join(root, "device-LAB-A", "log.txt"); fullPath != want {
		t.Fatalf("legacy download path %q, want %q", fullPath, want)
	}
}

func TestDownloadRejectsSymlinksAtEveryLevel(t *testing.T) {
	parts := []string{"contest-123", "东楼", "A-01", "device-LAB-A"}
	for level, part := range parts {
		t.Run(part, func(t *testing.T) {
			root, outside := t.TempDir(), t.TempDir()
			parent := filepath.Join(append([]string{root}, parts[:level]...)...)
			if err := os.MkdirAll(parent, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, filepath.Join(parent, part)); err != nil {
				t.Skipf("creating a symlink is unavailable: %v", err)
			}
			asset := Asset{ID: "LAB-A", Room: "东楼", Seat: "A-01"}
			req := TransferRequest{Direction: "download", LocalPath: root, RemotePath: "/log.txt", Contest: "contest-123"}
			folder, _, _, err := localTransferPaths(asset, req)
			if folder != nil {
				_ = folder.Close()
			}
			var rejected *operationError
			if !errors.As(err, &rejected) || rejected.code != "unsafe_local_destination" {
				t.Fatalf("symlink was not rejected at %s: %v", part, err)
			}
			entries, err := os.ReadDir(outside)
			if err != nil || len(entries) != 0 {
				t.Fatalf("symlink target was modified: %v %v", entries, err)
			}
		})
	}
}

func TestDownloadContestIsSetByNativeScope(t *testing.T) {
	req := TransferRequest{Contest: "trusted-contest"}
	if err := json.Unmarshal([]byte(`{"contest":"untrusted-contest","direction":"download"}`), &req); err != nil {
		t.Fatal(err)
	}
	if req.Contest != "trusted-contest" || req.Direction != "download" {
		t.Fatalf("request did not retain the trusted contest: %+v", req)
	}
}

type badStageFS struct{ localFS }

func (s badStageFS) Open(string) (io.ReadCloser, error) {
	return nil, errors.New("staging file cannot be read")
}

func TestInterruptedOrUnverifiedCopyDoesNotPublish(t *testing.T) {
	sourceDir, targetDir := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(sourceDir, "file.txt"), []byte("lab materials"), 0600); err != nil {
		t.Fatal(err)
	}
	source, dest := openLocalFS(t, sourceDir), openLocalFS(t, targetDir)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	res := copyAsset(ctx, "LAB-A", source, "file.txt", dest, "file.txt", false)
	if res.Status != "canceled" {
		t.Fatalf("cancellation %+v", res)
	}
	res = copyAsset(t.Context(), "LAB-A", source, "file.txt", badStageFS{dest}, "file.txt", false)
	if res.Status != "failed" {
		t.Fatalf("failed staging %+v", res)
	}
	entries, err := os.ReadDir(targetDir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("failed transfers must not publish files: %v, %v", entries, err)
	}
}

func TestConcurrentNoReplace(t *testing.T) {
	sourceDir, targetDir := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(sourceDir, "file.txt"), []byte("lab materials"), 0600); err != nil {
		t.Fatal(err)
	}
	source, dest := openLocalFS(t, sourceDir), openLocalFS(t, targetDir)
	done := make(chan Result, 2)
	for range 2 {
		go func() {
			done <- copyAsset(t.Context(), "LAB-A", source, "file.txt", dest, "file.txt", false)
		}()
	}
	rows := []Result{<-done, <-done}
	switch {
	case rows[0].Status == "ok" && rows[1].Code == "destination_exists":
	case rows[1].Status == "ok" && rows[0].Code == "destination_exists":
	default:
		t.Fatalf("expected exactly one successful publication: %+v", rows)
	}
}

func TestTransferPaths(t *testing.T) {
	for _, remote := range []string{
		"relative", "/../../file", "//host/path", "/tmp/../file", "/tmp/aux.txt", "/tmp/sub:stream", "/tmp/a\\b",
	} {
		if _, _, err := normalizeRemotePath(remote); err == nil {
			t.Fatalf("accepted %q", remote)
		}
	}
	if remote, targetOS, err := normalizeRemotePath("C:/Lab Files/log.txt"); err != nil || remote != "/C:/Lab Files/log.txt" || targetOS != "windows" {
		t.Fatalf("normalized %q %q %v", remote, targetOS, err)
	}
}
