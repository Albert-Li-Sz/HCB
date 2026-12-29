package server

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	journalName = "operations.bin"
	maxEntry    = 96 << 20
)

// The ledger lives in a private directory. Pending enrollment tickets need
// to survive restart until claimed, so keep them in encrypted records. The
// control token is independent from the ledger key, and may be rotated.
type journal struct {
	dir    string
	file   *os.File
	lock   *os.File
	aead   cipher.AEAD
	count  uint64
	broken bool
}

func privateDir(dir string) error {
	if dir == "" {
		return errors.New("请指定独立的数据目录")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return errors.New("数据目录必须是权限为 0700 的独立目录")
	}
	return nil
}
func writeKey(dir, name string) error {
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := io.WriteString(f, key(32)+"\n"); err != nil {
		return err
	}
	return f.Sync()
}

// Init is explicit: accidentally pointing a running server at a new empty
// directory must not clear the one-use history or the list of protected PCs.
func Init(dir string) error {
	if err := privateDir(dir); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	if len(entries) > 0 {
		return errors.New("请用空目录初始化，已有数据请直接启动服务")
	}
	for _, name := range []string{"admin.key", "ledger.key"} {
		if err := writeKey(dir, name); err != nil {
			return err
		}
	}
	f, err := os.OpenFile(filepath.Join(dir, journalName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	return f.Close()
}

func readKey(dir, name string) (string, error) {
	file := filepath.Join(dir, name)
	if err := privateFile(file); err != nil {
		return "", err
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	v := strings.TrimSpace(string(b))
	if _, err = hex.DecodeString(v); err != nil || len(v) != 64 || v != strings.ToLower(v) {
		return "", fmt.Errorf("%s 必须是 64 位小写十六进制值", name)
	}
	return v, nil
}

func privateFile(name string) error {
	info, err := os.Lstat(name)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return fmt.Errorf("%s 需为私有普通文件", filepath.Base(name))
	}
	return nil
}

func openJournal(dir string, db *state) (*journal, error) {
	if err := privateDir(dir); err != nil {
		return nil, err
	}
	lock, err := lockDir(dir)
	if err != nil {
		return nil, err
	}
	j := &journal{dir: dir, lock: lock}
	ok := false
	defer func() {
		if !ok {
			j.close()
		}
	}()
	secret, err := readKey(dir, "ledger.key")
	if err != nil {
		return nil, err
	}
	k, _ := hex.DecodeString(secret)
	block, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	j.aead, err = cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	name := filepath.Join(dir, journalName)
	if err := privateFile(name); err != nil {
		return nil, err
	}
	j.file, err = os.OpenFile(name, os.O_RDWR|os.O_APPEND, 0)
	if err != nil {
		return nil, err
	}
	for {
		var hdr [12]byte
		if _, err := io.ReadFull(j.file, hdr[:]); err == io.EOF {
			break
		} else if err != nil {
			return nil, err
		}
		n := int(binary.BigEndian.Uint32(hdr[:4]))
		if n > maxEntry || n < j.aead.NonceSize()+j.aead.Overhead() || binary.BigEndian.Uint64(hdr[4:]) != j.count {
			return nil, errors.New("部署记录损坏，请恢复完整备份")
		}
		frame := make([]byte, n)
		if _, err := io.ReadFull(j.file, frame); err != nil {
			return nil, err
		}
		ns := j.aead.NonceSize()
		raw, err := j.aead.Open(nil, frame[:ns], frame[ns:], hdr[:])
		if err != nil {
			return nil, fmt.Errorf("部署记录 %d 无法校验: %w", j.count, err)
		}
		var c change
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, err
		}
		db.apply(c)
		j.count++
	}
	ok = true
	return j, nil
}

func (j *journal) write(f *os.File, c change, seq uint64) error {
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	n := j.aead.NonceSize() + len(b) + j.aead.Overhead()
	if n > maxEntry {
		return errors.New("部署记录过大")
	}
	data := make([]byte, 12+j.aead.NonceSize(), 12+n)
	binary.BigEndian.PutUint32(data[:4], uint32(n))
	binary.BigEndian.PutUint64(data[4:12], seq)
	nonce := data[12:]
	if _, err := rand.Read(nonce); err != nil {
		return err
	}
	data = j.aead.Seal(data, nonce, b, data[:12])
	if _, err := f.Write(data); err != nil {
		return err
	}
	return f.Sync()
}
func (j *journal) append(c change) error {
	if j.broken {
		return errors.New("previous write failed")
	}
	if err := j.write(j.file, c, j.count); err != nil {
		j.broken = true
		return err
	}
	j.count++
	return nil
}

// Compact while holding the state lock, swapping in a fully synced snapshot
// atomically. A crash never replays a partial batch. Never truncate a broken
// ledger: that could lose the last evidence of an already consumed claim.
func (j *journal) compact(s *state) error {
	if j.broken {
		return errors.New("部署记录存在写入错误，未压缩")
	}
	f, err := os.CreateTemp(j.dir, ".compact-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = j.write(f, s.snapshot(), 0); err == nil {
		err = os.Rename(f.Name(), filepath.Join(j.dir, journalName))
	}
	if err != nil {
		f.Close()
		return err
	}
	old := j.file
	j.file = f
	j.count = 1
	if err := old.Close(); err != nil {
		return err
	}
	dir, err := os.Open(j.dir)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
func (j *journal) close() {
	if j.file != nil {
		j.file.Close()
	}
	if j.lock != nil {
		j.lock.Close()
	}
}
