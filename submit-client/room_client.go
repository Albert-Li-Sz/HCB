package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

var roomSecretPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var roomShortIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,24}$`)
var roomSitePattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)

func roomOwner(tid, site string) string {
	if site == "" {
		return tid
	}
	return tid + "/" + site
}

func roomSiteID(explicit, tid string, cfg config) (string, error) {
	id := explicit
	if id == "" {
		id = os.Getenv("HCB_SITE_ID")
	}
	// A station can host several contests. Never reuse an unrelated package's site.
	if id == "" && cfg.Tid == tid {
		id = cfg.SiteID
	}
	if id != "" && !roomSitePattern.MatchString(id) {
		return "", errors.New("考点编号无效，请核对考点安装包或 --site-id")
	}
	return id, nil
}

type roomView struct {
	State           string `json:"state"`
	CanBind         bool   `json:"canBind"`
	ReplacementOnly bool   `json:"replacementOnly,omitempty"`
	CanCorrect      bool   `json:"canCorrect"`
	NeedsKiosk      bool   `json:"needsKiosk,omitempty"`
	PairArea        string `json:"pairArea,omitempty"`
	ID              string `json:"id"`
	SiteID          string `json:"siteId,omitempty"`
	SiteName        string `json:"siteName,omitempty"`
	Title           string `json:"title"`
	English         string `json:"english"`
	BeginAt         int64  `json:"beginAt"`
	UnlockAt        *int64 `json:"unlockAt"`
	Now             int64  `json:"now"`
	Seat            string `json:"seat,omitempty"`
	TeamName        string `json:"teamName,omitempty"`
	TeamEnglish     string `json:"teamEnglish,omitempty"`
	School          string `json:"school,omitempty"`
	Logo            string `json:"logo,omitempty"`
	LogoVersion     string `json:"logoVersion,omitempty"`
	ManualLogin     bool   `json:"manualLogin,omitempty"`
	Override        string `json:"override,omitempty"`
	Online          bool   `json:"online"`
	Error           string `json:"error,omitempty"`
	Deployment      string `json:"deployment,omitempty"`
	SuggestedSeat   string `json:"suggestedSeat,omitempty"`
	Network         string `json:"network,omitempty"`
}

type roomReply struct {
	roomView
	Proof           string `json:"proof"`
	Ticket          string `json:"ticket"`
	BindingRevision string `json:"bindingRevision"`
	Enrolled        bool   `json:"enrolled,omitempty"`
	MachineID       string `json:"machineId,omitempty"`
}

type roomRemote struct {
	api    *apiClient
	tid    string
	siteID string
	key    string
	host   string
	guard  string
}

// A launch acknowledgement can only describe a specific one-use attempt.
// The ticket itself stays out of status requests and the local waiting UI.
type roomLaunchReport struct {
	attempt string
	stage   string
}

type roomServerError struct{ status int }

func (e roomServerError) Error() string {
	switch e.status {
	case http.StatusBadRequest:
		return "请核对完整座位号和比赛配置"
	case http.StatusForbidden:
		return "当前状态未获授权，请联系技术组核对"
	case http.StatusNotFound:
		return "找不到本场机房服务，请联系技术组"
	case http.StatusConflict:
		return "机位或放行状态已变更，请刷新后核对"
	case http.StatusLocked:
		return "等待工作人员开启配机"
	case http.StatusTooManyRequests:
		return "请求过于频繁，请稍后重试"
	default:
		return "机房服务暂不可用，请稍后重试"
	}
}

func (r roomRemote) request(ctx context.Context, action, seat, binding string, report roomLaunchReport) (roomReply, error) {
	return r.requestWithGrant(ctx, action, seat, binding, report, nil)
}

func (r roomRemote) requestWithGrant(ctx context.Context, action, seat, binding string, report roomLaunchReport, grant *deployGrant) (roomReply, error) {
	var reply roomReply
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	body := map[string]string{"action": action, "tid": r.tid, "host": r.host, "os": runtime.GOOS}
	if grant != nil {
		if action != "register" || grant.Tid != r.tid || grant.SiteID != r.siteID || grant.Server != r.api.base {
			return reply, errors.New("本机配机信息与比赛站点不匹配")
		}
		body["machineId"] = grant.MachineID
	}
	if r.siteID != "" {
		body["siteId"] = r.siteID
	}
	if r.guard != "" {
		body["guard"] = r.guard
	}
	if seat != "" {
		body["seat"] = seat
	}
	if binding != "" {
		body["bindingRevision"] = binding
	}
	if action == "status" && report.attempt != "" && report.stage != "" {
		body["attempt"], body["launch"] = report.attempt, report.stage
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return reply, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.api.base+"/hcb-agent/room", bytes.NewReader(payload))
	if err != nil {
		return reply, errors.New("比赛站点地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Referer", r.api.base+"/")
	req.Header.Set("User-Agent", "HCB-Agent/"+version)
	req.Header.Set("X-HCB-Room", r.key)
	if grant != nil {
		req.Header.Set("X-HCB-Enrollment", grant.Token)
	}
	resp, err := r.api.http.Do(req)
	if err != nil {
		return reply, errors.New("连接比赛服务器失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return reply, roomServerError{status: resp.StatusCode}
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
	if err != nil || len(raw) > 64<<10 || json.Unmarshal(raw, &reply) != nil {
		return roomReply{}, errors.New("机房服务返回无效状态")
	}
	if (r.siteID != "" && reply.SiteID != r.siteID) || (reply.SiteID != "" && !roomSitePattern.MatchString(reply.SiteID)) {
		return roomReply{}, errors.New("机房服务返回的考点与本机不符，请联系技术组")
	}
	switch reply.State {
	case "pending", "revoked", "unbound", "waiting", "released", "opened", "ended":
	default:
		return roomReply{}, errors.New("机房服务返回未知状态")
	}
	reply.Online = true
	// Local HTTP must not reflect arbitrary server error bodies or device tokens.
	reply.Error = ""
	reply.LogoVersion = ""
	reply.Deployment, reply.SuggestedSeat, reply.Network = "", "", ""
	if !roomShortIDPattern.MatchString(reply.ID) {
		reply.ID = ""
	}
	return reply, nil
}

func (r roomRemote) contestURL(reply roomReply) (string, error) {
	// Manual entry uses a ticket as well so Hydro can enforce the workstation
	// binding before it shows the normal login form.
	if !roomSecretPattern.MatchString(reply.Ticket) || (!reply.ManualLogin && !roomSecretPattern.MatchString(reply.Proof)) {
		return "", errors.New("机房服务没有返回有效的入场授权")
	}
	return r.api.base + "/hcb-agent/room/entry#" + reply.Ticket, nil
}

func newRoomSecret() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

func roomDigest(text string) string {
	hash := sha256.Sum256([]byte(text))
	return hex.EncodeToString(hash[:])
}

func roomIdentity(filename string) (string, error) {
	if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
		return "", err
	}
	// A fresh install is exclusive. A second Agent process reuses the room
	// identity rather than assigning a new identity to the same workstation.
	token, err := newRoomSecret()
	if err != nil {
		return "", err
	}
	file, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if os.IsExist(err) {
		meta, statErr := os.Lstat(filename)
		if statErr != nil {
			return "", statErr
		}
		if !meta.Mode().IsRegular() || (runtime.GOOS != "windows" && meta.Mode().Perm()&0077 != 0) {
			return "", errors.New("本机机房登记凭据的权限无效，请联系技术组")
		}
		for i := 0; i < 10; i++ {
			raw, readErr := os.ReadFile(filename)
			if readErr != nil {
				return "", readErr
			}
			if roomSecretPattern.Match(raw) {
				return string(raw), nil
			}
			time.Sleep(10 * time.Millisecond)
		}
		return "", errors.New("本机机房登记凭据无效，请联系技术组")
	}
	if err != nil {
		return "", err
	}
	_, writeErr := file.WriteString(token)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		_ = os.Remove(filename)
		return "", errors.Join(writeErr, closeErr)
	}
	return token, nil
}

type roomProofFiles struct {
	proof  string
	marker string
	tid    string
	owned  string // fingerprint installed by this controller, never the raw grant
}

func (f *roomProofFiles) save(proof string) error {
	if !roomSecretPattern.MatchString(proof) {
		return errors.New("无效的入场授权")
	}
	// Store only a fingerprint in the ownership marker. An interrupted write
	// cannot make shutdown delete an unrelated Agent authorization.
	marker := f.tid + ":" + roomDigest(proof)
	if err := atomicCopy(f.marker, strings.NewReader(marker), 0600); err != nil {
		return fmt.Errorf("保存本机授权登记失败：%w", err)
	}
	if err := atomicCopy(f.proof, strings.NewReader(proof), 0600); err != nil {
		return err
	}
	f.owned = marker
	return nil
}

func (f roomProofFiles) current() string {
	marker, err := os.ReadFile(f.marker)
	if err != nil {
		return ""
	}
	raw, err := os.ReadFile(f.proof)
	if err != nil || !roomSecretPattern.Match(raw) || string(marker) != f.tid+":"+roomDigest(string(raw)) ||
		(f.owned != "" && string(marker) != f.owned) {
		return ""
	}
	return string(raw)
}

func (f roomProofFiles) clear() {
	if f.current() != "" {
		_ = os.Remove(f.proof)
		_ = os.Remove(f.marker)
	}
}

// A waiting-only process never installed a CLI grant. A newer launch may
// already have opened a different team on the same workstation and contest.
func (f roomProofFiles) clearOwn() {
	if f.owned != "" {
		f.clear()
	}
}
