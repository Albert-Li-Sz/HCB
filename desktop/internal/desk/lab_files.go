package desk

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labfile"
)

type labPick struct {
	purpose string
	mode    string
	path    string
	expires time.Time
}

// Re-open only the latest chosen file. Never take a path from the UI and
// never retain a raw workbook (including ignored private columns) in the worker.
type labRosterFile struct {
	token, name, path string
	digest            [32]byte
	expires           time.Time
}

func pickPermission(action, mode string) string {
	switch action {
	case "labImport", "labExportCsv", "labExportLabels", "labTemplate", "labBadge":
		if mode == "" {
			return "manage"
		}
	case "labRemotePick":
		switch mode {
		case "upload", "uploadFolder":
			return "distribute"
		case "download":
			return "collect"
		}
	}
	return ""
}

func (s *labScope) prunePicks(now time.Time) {
	for key, pick := range s.pickTickets {
		if !pick.expires.After(now) {
			delete(s.pickTickets, key)
		}
	}
	for key, pick := range s.paths {
		if !pick.expires.After(now) {
			delete(s.paths, key)
		}
	}
}

func (s *labScope) newPickTicket(ctx context.Context, body json.RawMessage) response {
	var request struct{ Purpose, Mode string }
	if !decodeLab(body, &request) {
		return fail("无效的文件选择请求", 400)
	}
	permission := pickPermission(request.Purpose, request.Mode)
	if permission == "" {
		return fail("无效的文件选择请求", 400)
	}
	if permission != "manage" && !s.trusted {
		return fail("远程机房操作需要 HTTPS 或回环地址，以便安全核对设备名单", 403)
	}
	if _, _, failure := s.require(ctx, permission, nil); failure.Error != "" {
		return failure
	}
	now := time.Now()
	s.prunePicks(now)
	if len(s.pickTickets) >= 16 {
		return fail("文件选择过多，请关闭多余的对话框后重试", 429)
	}
	ticket := rand.Text()
	s.pickTickets[ticket] = labPick{purpose: request.Purpose, mode: request.Mode, expires: now.Add(5 * time.Minute)}
	return data(map[string]string{"ticket": ticket})
}

func (s *labScope) pickedPath(action, mode string, in input) (string, response) {
	s.prunePicks(time.Now())
	ticket, exists := s.pickTickets[in.NativePick]
	delete(s.pickTickets, in.NativePick)
	path := in.NativePath
	if !exists || ticket.purpose != action || ticket.mode != mode {
		return "", fail("文件选择已失效，请重新选择", 409)
	}
	if path == "" {
		return "", data(map[string]bool{"canceled": true})
	}
	if !filepath.IsAbs(path) || len(path) > 4096 {
		return "", fail("文件选择已失效，请重新选择", 409)
	}
	return filepath.Clean(path), response{}
}

func (s *labScope) rememberPath(path, mode string) response {
	expectedFolder := mode != "upload"
	info, err := os.Stat(path)
	if err != nil || (expectedFolder && !info.IsDir()) || (!expectedFolder && !info.Mode().IsRegular()) {
		return fail("所选文件或目录已不可用，请重新选择", 400)
	}
	for id, pick := range s.paths {
		if pick.mode == mode {
			delete(s.paths, id)
		}
	}
	token := rand.Text()
	s.paths[token] = labPick{mode: mode, path: path, expires: time.Now().Add(15 * time.Minute)}
	return data(map[string]string{"token": token, "name": filepath.Base(path)})
}

func (s *labScope) transferPath(token, direction string) string {
	s.prunePicks(time.Now())
	pick := s.paths[token]
	if pick.mode == direction || (direction == "upload" && pick.mode == "uploadFolder") {
		return pick.path
	}
	return ""
}

func (s *labScope) labFile(ctx context.Context, action string, in input) response {
	switch action {
	case "labImport":
		var request struct {
			Text *string
			Name string
		}
		if !decodeLab(in.Body, &request) || len(request.Name) > 128 {
			return fail("无效的名单导入请求", 400)
		}
		if request.Text != nil {
			if _, _, failure := s.require(ctx, "manage", nil); failure.Error != "" {
				return failure
			}
			return s.parseLabSheet(labRosterFile{name: request.Name}, []byte(*request.Text), nil)
		}
		path, reply := s.pickedPath(action, "", in)
		if path == "" {
			return reply
		}
		if _, _, failure := s.require(ctx, "manage", nil); failure.Error != "" {
			return failure
		}
		return s.readLabSheet(labRosterFile{name: filepath.Base(path), path: path}, nil)
	case "labRemap":
		var request struct {
			Text    *string
			Token   string
			Mapping []labfile.ColumnMapping
		}
		if !decodeLab(in.Body, &request) || len(request.Mapping) == 0 || len(request.Mapping) > 2 {
			return fail("请核对表格列设置", 400)
		}
		source := s.rosterFile
		if request.Token == "" || source.token != request.Token || time.Now().After(source.expires) || (request.Text != nil) != (source.path == "") {
			return fail("表格预览已失效，请重新导入", 409)
		}
		if _, _, failure := s.require(ctx, "manage", nil); failure.Error != "" {
			return failure
		}
		if request.Text != nil {
			return s.parseLabSheet(source, []byte(*request.Text), request.Mapping)
		}
		return s.readLabSheet(source, request.Mapping)
	case "labExportLabels":
		var request labfile.DeskLabels
		if !decodeLab(in.Body, &request) || request.Version < 1 || len(request.Rows) == 0 {
			return fail("请先发布含有队伍的座位表", 400)
		}
		path, reply := s.pickedPath(action, "", in)
		if path == "" {
			return reply
		}
		auth, _, failure := s.require(ctx, "manage", nil)
		if failure.Error != "" {
			return failure
		}
		if auth.PublishedVersion != request.Version || auth.SiteRevision != request.SiteRevision {
			return fail("已发布座位表有变化，请刷新后重新导出桌签", 409)
		}
		request.SiteName = auth.SiteName
		raw, err := labfile.ExportLabels(request)
		if err != nil {
			return fail(err.Error(), 400)
		}
		return saveLabFile(path, ".html", raw)
	case "labTemplate", "labExportCsv", "labBadge":
		var request struct {
			Rows         []labfile.SeatRow
			SiteRevision int64
		}
		if action == "labExportCsv" && (!decodeLab(in.Body, &request) || request.Rows == nil) {
			return fail("无效的座位表导出请求", 400)
		}
		path, reply := s.pickedPath(action, "", in)
		if path == "" {
			return reply
		}
		auth, _, failure := s.require(ctx, "manage", nil)
		if failure.Error != "" {
			return failure
		}
		if action == "labTemplate" {
			return saveLabFile(path, ".xlsx", labfile.RosterTemplate())
		}
		if action == "labBadge" {
			return readLabBadge(path)
		}
		if auth.SiteRevision != request.SiteRevision {
			return fail("报名或考点分配有变化，请刷新后重新导出座位表", 409)
		}
		return saveLabCSV(path, request.Rows, auth.SiteName)
	case "labRemotePick":
		var request struct{ Mode string }
		if !decodeLab(in.Body, &request) || pickPermission(action, request.Mode) == "" {
			return fail("无效的文件选择请求", 400)
		}
		path, reply := s.pickedPath(action, request.Mode, in)
		if path == "" {
			return reply
		}
		if _, _, failure := s.require(ctx, pickPermission(action, request.Mode), nil); failure.Error != "" {
			return failure
		}
		return s.rememberPath(path, request.Mode)
	}
	return fail("不支持此文件操作", 400)
}

// Decode before sending anything to the UI. Re-encoding removes EXIF and
// non-image payloads, and the returned preview is exactly what will be saved.
func readLabBadge(path string) response {
	const max = 2 << 20
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > max {
		return fail("请选择不超过 2 MiB 的校徽图片", 400)
	}
	f, err := os.Open(path)
	if err != nil {
		return fail("校徽图片无法读取", 400)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || len(raw) > max {
		return fail("校徽图片无法读取或过大", 400)
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "jpeg" && format != "png") || config.Width <= 0 || config.Height <= 0 || config.Width > 1024 || config.Height > 1024 {
		return fail("请选择长边不超过 1024 像素的 PNG 或 JPEG 图片", 400)
	}
	decoded, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return fail("校徽图片不完整", 400)
	}
	var output bytes.Buffer
	if err := png.Encode(&output, decoded); err != nil || output.Len() > 768<<10 {
		return fail("校徽转换后超过 768 KiB，请使用较小的图片", 400)
	}
	return data(map[string]string{"url": "data:image/png;base64," + base64.StdEncoding.EncodeToString(output.Bytes())})
}

func (s *labScope) parseLabSheet(source labRosterFile, raw []byte, mapping []labfile.ColumnMapping) response {
	if len(raw) > labfile.MaxInputBytes {
		return fail("名单文件过大", 413)
	}
	digest := sha256.Sum256(raw)
	if source.token != "" && source.digest != digest {
		return fail("表格内容已变化，请重新导入并核对", 409)
	}
	parsed, err := labfile.MapColumns(source.name, raw, mapping)
	if err != nil {
		return fail(err.Error(), 400)
	}
	if source.token == "" {
		source.token = rand.Text()
		source.digest = digest
		source.expires = time.Now().Add(15 * time.Minute)
	}
	parsed.Token = source.token
	reply := labData(parsed)
	if reply.Error == "" {
		s.rosterFile = source
	}
	return reply
}

func (s *labScope) readLabSheet(source labRosterFile, mapping []labfile.ColumnMapping) response {
	path := source.path
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return fail("无法读取所选文件", 400)
	}
	if info.Size() > labfile.MaxInputBytes {
		return fail("名单文件过大", 413)
	}
	file, err := os.Open(path)
	if err != nil {
		return fail("无法读取所选文件", 400)
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, labfile.MaxInputBytes+1))
	if err != nil {
		return fail("无法读取所选文件", 400)
	}
	return s.parseLabSheet(source, raw, mapping)
}

func saveLabCSV(path string, rows []labfile.SeatRow, siteName string) response {
	raw, err := labfile.ExportSiteCSV(rows, siteName)
	if err != nil {
		return fail(err.Error(), 400)
	}
	return saveLabFile(path, ".csv", raw)
}

func saveLabFile(path, extension string, raw []byte) response {
	if !strings.EqualFold(filepath.Ext(path), extension) {
		return fail("请使用 "+extension+" 文件名保存", 400)
	}
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return fail("无法写入所选文件", 400)
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".hcb-seating-*.part")
	if err != nil {
		return fail("无法写入所选目录", 400)
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(raw)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil || os.Rename(file.Name(), path) != nil {
		return fail("未能保存完整文件", 400)
	}
	return data(map[string]any{"path": path, "size": len(raw)})
}
