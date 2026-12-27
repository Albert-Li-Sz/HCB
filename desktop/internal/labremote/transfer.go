package labremote

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/pkg/sftp"
)

type transferFS interface {
	Lstat(string) (fs.FileInfo, error)
	ReadDir(string) ([]fs.FileInfo, error)
	Open(string) (io.ReadCloser, error)
	Create(string) (io.WriteCloser, error)
	Mkdir(string) error
	RemoveAll(string) error
	Publish(staged, final string, overwrite bool) error
}

type remoteFS interface {
	transferFS
	Close() error
}

type sftpFS struct{ *sftp.Client }

func (s *sftpFS) Open(name string) (io.ReadCloser, error) { return s.Client.Open(name) }
func (s *sftpFS) Create(name string) (io.WriteCloser, error) {
	file, err := s.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL)
	if err != nil {
		return nil, err
	}
	if err := file.Chmod(0600); err != nil {
		_ = file.Close()
		return nil, err
	}
	return file, nil
}

func (s *sftpFS) Mkdir(name string) error {
	if err := s.Client.Mkdir(name); err != nil {
		return err
	}
	if err := s.Chmod(name, 0700); err != nil {
		_ = s.RemoveDirectory(name)
		return err
	}
	return nil
}

func (s *sftpFS) Publish(staged, final string, overwrite bool) error {
	if overwrite {
		if _, ok := s.HasExtension("posix-rename@openssh.com"); !ok {
			return tagged("overwrite_unsupported", "remote SFTP server does not support atomic replacement")
		}
		return s.PosixRename(staged, final)
	}
	return s.Rename(staged, final)
}

type localFS struct{ *os.Root }

func (l localFS) Lstat(name string) (fs.FileInfo, error) {
	return l.Root.Lstat(filepath.FromSlash(name))
}

func (l localFS) ReadDir(name string) ([]fs.FileInfo, error) {
	file, err := l.Root.Open(filepath.FromSlash(name))
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return file.Readdir(-1)
}

func (l localFS) Open(name string) (io.ReadCloser, error) {
	return l.Root.Open(filepath.FromSlash(name))
}

func (l localFS) Create(name string) (io.WriteCloser, error) {
	return l.Root.OpenFile(filepath.FromSlash(name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
}

func (l localFS) Mkdir(name string) error {
	return l.Root.Mkdir(filepath.FromSlash(name), 0700)
}

func (l localFS) RemoveAll(name string) error {
	return l.Root.RemoveAll(filepath.FromSlash(name))
}

func (l localFS) Publish(staged, final string, overwrite bool) error {
	staged, final = filepath.FromSlash(staged), filepath.FromSlash(final)
	if overwrite {
		return l.Root.Rename(staged, final)
	}
	return renameWithoutReplace(l.Root, staged, final)
}

// Transfer copies a file or directory to or from each approved asset. Uploads use
// the entire remote path as destination. Downloads use an existing local root,
// grouping collected files by contest, room, seat and device when Contest is
// set. Otherwise only the device directory is added. Directories are never merged.
func (c *Client) Transfer(ctx context.Context, req TransferRequest) ([]Result, error) {
	if req.Direction != "upload" && req.Direction != "download" {
		return nil, errors.New("transfer direction must be upload or download")
	}
	if !filepath.IsAbs(req.LocalPath) || strings.ContainsRune(req.LocalPath, 0) {
		return nil, errors.New("local path must be absolute")
	}
	local := filepath.Clean(req.LocalPath)
	if req.Direction == "upload" && !validName(filepath.Base(local)) {
		return nil, errors.New("select a named local file or directory")
	}
	remote, targetOS, err := normalizeRemotePath(req.RemotePath)
	if err != nil {
		return nil, err
	}
	req.LocalPath, req.RemotePath = local, remote
	return c.batch(ctx, req.Batch, targetOS, 300, func(ctx context.Context, conn connection, asset Asset) Result {
		return transferAsset(ctx, conn, asset, req)
	})
}

func normalizeRemotePath(name string) (remote string, targetOS string, err error) {
	if windowsDrive(name) {
		name = "/" + name
	}
	if !strings.HasPrefix(name, "/") || name == "/" || path.Clean(name) != name {
		return "", "", errors.New("remote path must be an absolute file or directory path without traversal")
	}
	parts := strings.Split(strings.TrimPrefix(name, "/"), "/")
	for i, item := range parts {
		if i == 0 && len(parts) > 1 && len(item) == 2 && windowsDrive(item+"/") {
			targetOS = "windows"
			continue
		}
		if !validName(item) {
			return "", "", errors.New("remote path contains an unsupported file name")
		}
	}
	return name, targetOS, nil
}

func windowsDrive(name string) bool {
	return len(name) >= 3 && ((name[0] >= 'a' && name[0] <= 'z') || (name[0] >= 'A' && name[0] <= 'Z')) && name[1:3] == ":/"
}

const invalidPathCharacters = `/\:*?"<>|`

func validName(name string) bool {
	if name == "" || name == "." || name == ".." || !utf8.ValidString(name) ||
		strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") ||
		strings.ContainsAny(name, invalidPathCharacters) || strings.ContainsFunc(name, unicode.IsControl) {
		return false
	}
	base, _, _ := strings.Cut(strings.ToUpper(name), ".")
	base = strings.TrimRight(base, " ")
	switch base {
	case "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$":
		return false
	}
	for _, prefix := range []string{"COM", "LPT"} {
		if suffix, ok := strings.CutPrefix(base, prefix); ok &&
			utf8.RuneCountInString(suffix) == 1 && strings.ContainsAny(suffix, "0123456789¹²³") {
			return false
		}
	}
	return true
}

func transferAsset(ctx context.Context, conn connection, asset Asset, req TransferRequest) Result {
	local, relative, localPath, err := localTransferPaths(asset, req)
	if err != nil {
		return transferFailure(ctx, asset.ID, "local_path_failed", err)
	}
	defer local.Close()
	remote, err := conn.Filesystem()
	if err != nil {
		return failure(ctx, asset.ID, "sftp_unavailable", err)
	}
	defer remote.Close()

	var outcome Result
	if req.Direction == "upload" {
		outcome = copyAsset(ctx, asset.ID, localFS{local}, relative, remote, req.RemotePath, req.Overwrite)
	} else {
		outcome = copyAsset(ctx, asset.ID, remote, req.RemotePath, localFS{local}, relative, req.Overwrite)
	}
	outcome.LocalPath, outcome.RemotePath = localPath, req.RemotePath
	return outcome
}

func localTransferPaths(asset Asset, req TransferRequest) (*os.Root, string, string, error) {
	if req.Direction == "upload" {
		root, err := os.OpenRoot(filepath.Dir(req.LocalPath))
		return root, filepath.Base(req.LocalPath), req.LocalPath, err
	}
	name := path.Base(req.RemotePath)
	if !validName(name) {
		return nil, "", "", tagged("unsafe_local_destination", "download requires a valid file name")
	}
	folder, err := os.OpenRoot(req.LocalPath)
	if err != nil {
		return nil, "", "", err
	}
	device := "device-" + asset.ID
	parts := []string{device}
	if req.Contest != "" {
		parts = []string{
			downloadGroup(req.Contest, "未命名比赛"),
			downloadGroup(asset.Room, "未分机房"),
			downloadGroup(asset.Seat, "未分座位"),
			device,
		}
	}
	localPath := req.LocalPath
	for _, part := range parts {
		next, err := openDownloadFolder(folder, part)
		_ = folder.Close()
		if err != nil {
			return nil, "", "", err
		}
		folder = next
		localPath = filepath.Join(localPath, part)
	}
	return folder, name, filepath.Join(localPath, name), nil
}

func downloadGroup(value, unnamed string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return unnamed
	}
	const maxLabelBytes = 80
	if len(value) <= maxLabelBytes && !strings.ContainsRune(value, '~') && validName(value) {
		return value
	}
	label := strings.Map(func(r rune) rune {
		if r == '~' || strings.ContainsRune(invalidPathCharacters, r) || unicode.IsControl(r) {
			return '_'
		}
		return r
	}, value)
	if len(label) > maxLabelBytes {
		end := maxLabelBytes
		for !utf8.RuneStart(label[end]) {
			end--
		}
		label = label[:end]
	}
	label = strings.Trim(label, " .")
	if !validName(label) {
		label = unnamed
	}
	// Different labels can reduce to the same text after escaping or shortening.
	digest := sha256.Sum256([]byte(value))
	return fmt.Sprintf("%s~%x", label, digest[:8])
}

func openDownloadFolder(root *os.Root, name string) (*os.Root, error) {
	if !validName(name) {
		return nil, tagged("unsafe_local_destination", "download path contains an invalid directory name")
	}
	if err := root.Mkdir(name, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 {
		return nil, tagged("unsafe_local_destination", "download destination must be a regular directory")
	}
	folder, err := root.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := folder.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		_ = folder.Close()
		return nil, tagged("unsafe_local_destination", "download directory changed while it was being opened")
	}
	return folder, nil
}

func copyAsset(ctx context.Context, id string, source transferFS, from string, dest transferFS, to string, overwrite bool) Result {
	info, err := source.Lstat(from)
	if err != nil {
		return transferFailure(ctx, id, "source_unreadable", err)
	}
	if _, err := checkDestination(dest, to, info, overwrite); err != nil {
		return transferFailure(ctx, id, "destination_unavailable", err)
	}
	if err := ctx.Err(); err != nil {
		return failure(ctx, id, "canceled", err)
	}

	tempDir := path.Join(path.Dir(to), ".hcb-transfer-"+rand.Text())
	if err := dest.Mkdir(tempDir); err != nil {
		return transferFailure(ctx, id, "staging_failed", err)
	}
	defer dest.RemoveAll(tempDir)
	staged := path.Join(tempDir, "payload")
	size, err := copyTree(ctx, source, from, info, dest, staged)
	if err != nil {
		return transferFailure(ctx, id, "transfer_failed", err)
	}
	replace, err := checkDestination(dest, to, info, overwrite)
	if err != nil {
		return transferFailure(ctx, id, "destination_unavailable", err)
	}
	if err := ctx.Err(); err != nil {
		return failure(ctx, id, "canceled", err)
	}
	// For a new destination use the server's non-overwriting rename even when
	// the operator has allowed file replacement.
	if err := dest.Publish(staged, to, replace); err != nil {
		res := transferFailure(ctx, id, "publish_failed", err)
		if ctx.Err() != nil || errors.Is(err, io.EOF) || errors.Is(err, net.ErrClosed) ||
			errors.Is(err, sftp.ErrSSHFxConnectionLost) || errors.Is(err, sftp.ErrSSHFxNoConnection) {
			res.Status = "outcome_unknown"
		} else if !replace && res.Code == "publish_failed" {
			// Some SFTP servers return only a generic failure when another writer won the destination.
			if _, statErr := dest.Lstat(to); statErr == nil {
				res.Code, res.Message = "destination_exists", "destination already exists"
			}
		}
		return res
	}
	return Result{AssetID: id, Status: "ok", Bytes: size}
}

func checkDestination(dest transferFS, name string, source fs.FileInfo, overwrite bool) (replace bool, err error) {
	if !source.IsDir() && !source.Mode().IsRegular() {
		return false, tagged("unsupported_source", "transfer source must be a regular file or directory")
	}
	info, err := dest.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if overwrite && source.Mode().IsRegular() && info.Mode().IsRegular() {
		return true, nil
	}
	return false, tagged("destination_exists", "destination already exists")
}

func copyTree(ctx context.Context, source transferFS, from string, info fs.FileInfo, dest transferFS, to string) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if info.Mode().IsRegular() {
		return copyFile(ctx, source, from, info, dest, to)
	}
	if !info.IsDir() {
		return 0, tagged("unsupported_source", "symbolic links and special files cannot be transferred")
	}
	if err := dest.Mkdir(to); err != nil {
		return 0, err
	}
	entries, err := source.ReadDir(from)
	if err != nil {
		return 0, err
	}
	var total int64
	for _, entry := range entries {
		if !validName(entry.Name()) {
			return 0, tagged("unsupported_source", "directory contains an unsupported file name")
		}
		size, err := copyTree(ctx, source, path.Join(from, entry.Name()), entry, dest, path.Join(to, entry.Name()))
		if err != nil {
			return 0, fmt.Errorf("copy %s: %w", entry.Name(), err)
		}
		total += size
	}
	return total, nil
}

type contextReader struct {
	ctx context.Context
	io.Reader
}

func (r contextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(buffer)
}

func copyFile(ctx context.Context, source transferFS, from string, info fs.FileInfo, dest transferFS, to string) (int64, error) {
	input, err := source.Open(from)
	if err != nil {
		return 0, err
	}
	defer input.Close()
	output, err := dest.Create(to)
	if err != nil {
		return 0, err
	}
	before := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(output, before), contextReader{ctx, input})
	if err := errors.Join(copyErr, output.Close()); err != nil {
		return 0, err
	}
	current, err := source.Lstat(from)
	if err != nil {
		return 0, err
	}
	if size != info.Size() || current.Size() != size || !current.ModTime().Equal(info.ModTime()) || !current.Mode().IsRegular() {
		return 0, tagged("source_changed", "source file changed during transfer")
	}

	staged, err := dest.Open(to)
	if err != nil {
		return 0, err
	}
	defer staged.Close()
	after := sha256.New()
	stagedSize, err := io.Copy(after, contextReader{ctx, staged})
	if err != nil {
		return 0, err
	}
	if size != stagedSize || string(before.Sum(nil)) != string(after.Sum(nil)) {
		return 0, tagged("verification_failed", "staged file differs from the source")
	}
	return size, nil
}

func transferFailure(ctx context.Context, id, code string, err error) Result {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		code = "file_missing"
	case errors.Is(err, fs.ErrPermission):
		code = "permission_denied"
	case errors.Is(err, fs.ErrExist):
		code = "destination_exists"
	}
	return failure(ctx, id, code, err)
}
