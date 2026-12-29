package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"hcb/deploy/internal/clone"
	"hcb/deploy/internal/model"
	"hcb/deploy/internal/pxe"
	"hcb/deploy/internal/transfer"
)

type resource struct {
	model.CatalogImage
	file  *os.File
	stamp time.Time
}

func (r resource) available() bool {
	if r.file == nil {
		return false
	}
	stat, err := r.file.Stat()
	return err == nil && stat.Size() == r.Size && r.stamp.Equal(stat.ModTime())
}

func (s *Server) addImage(ctx context.Context, path string, meta pxe.Metadata) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > transfer.MaxImageSize {
		return fmt.Errorf("%s 不是支持的本地镜像文件", path)
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		if !keep {
			f.Close()
		}
	}()
	r := resource{file: f, stamp: info.ModTime()}
	r.Name = filepath.Base(path)
	r.Size = info.Size()
	switch strings.ToLower(filepath.Ext(path)) {
	case ".iso":
		r.Kind = "iso"
		if meta.Size != info.Size() {
			return fmt.Errorf("%s 大小与启动目录对应的 ISO 不一致", r.Name)
		}
		digest := sha256.New()
		buf := make([]byte, 1<<20)
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			n, err := f.Read(buf)
			if n > 0 {
				digest.Write(buf[:n])
			}
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
		}
		r.SHA256 = hex.EncodeToString(digest.Sum(nil))
		if r.SHA256 != meta.SHA256 {
			return fmt.Errorf("%s 与启动目录对应的 ISO 校验值不一致", r.Name)
		}
	case ".hcbimg":
		r.Kind = "clone"
		manifest, err := clone.Inspect(ctx, path, "")
		if err != nil {
			return err
		}
		r.SHA256, r.DiskBytes, r.Sector = manifest.SHA256, manifest.Size, manifest.Sector
	default:
		return errors.New("仅支持 .iso 或 .hcbimg 镜像")
	}
	stat, err := os.Lstat(path)
	held, heldErr := f.Stat()
	if err != nil || heldErr != nil || !os.SameFile(info, stat) || !os.SameFile(info, held) || !r.available() {
		return errors.New("校验期间镜像已发生变化")
	}
	r.ID = r.SHA256
	if _, ok := s.resources[r.ID]; ok {
		return fmt.Errorf("%s 镜像重复", r.Name)
	}
	s.resources[r.ID] = r
	s.catalog = append(s.catalog, r.CatalogImage)
	keep = true
	return nil
}
func (s *Server) checkResource(b model.Batch) (resource, error) {
	r, ok := s.resources[b.ImageID]
	if !ok || !s.demo && !r.available() {
		return r, errors.New("镜像缺失或已变更，请核对启动目录和镜像，再重启服务")
	}
	return r, nil
}

func (s *Server) permitImage(r *http.Request) (resource, imageLease, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, ok := s.db.stations[r.PathValue("id")]
	if !ok || !authorized(m.BootHash, bearer(r)) {
		return resource{}, imageLease{}, errAuth
	}
	b := s.db.batches[m.BatchID]
	if !s.approved(m, b) {
		return resource{}, imageLease{}, errors.New("下载已暂停或授权已失效")
	}
	img, err := s.checkResource(b)
	return img, imageLease{m.MachineID, m.BatchID, m.Challenge}, err
}
func (s *Server) image(w http.ResponseWriter, r *http.Request) {
	img, lease, err := s.permitImage(r)
	if err != nil {
		fail(w, err)
		return
	}
	ranges := r.Header.Values("Range")
	if len(ranges) > 1 || strings.Contains(r.Header.Get("Range"), ",") {
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", img.Size))
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("ETag", `"`+img.SHA256+`"`)
	// Each receiver has its own seek cursor. The underlying descriptor stays
	// pinned to the exact file that was inspected at service startup.
	out := &pacedImageWriter{ResponseWriter: w, ctx: r.Context(), server: s, lease: lease}
	http.ServeContent(out, r, img.Name, img.stamp, io.NewSectionReader(img.file, 0, img.Size))
}
