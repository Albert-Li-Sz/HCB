package desk

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/labremote"
	"github.com/gofrs/flock"
)

type labAuditOutcome struct {
	AssetID  string `json:"assetId"`
	Status   string `json:"status"`
	Code     string `json:"code,omitempty"`
	ExitCode *int   `json:"exitCode,omitempty"`
}

type labAuditRecord struct {
	At       time.Time         `json:"at"`
	Contest  string            `json:"contest"`
	SiteID   string            `json:"siteId,omitempty"`
	ID       string            `json:"id"`
	Action   string            `json:"action"`
	Operator int               `json:"operator"`
	State    string            `json:"state"`
	Targets  []string          `json:"targets"`
	Result   []labAuditOutcome `json:"result,omitempty"`
}

func (s *labScope) audit(task *labTask, state string, results []labremote.Result) error {
	if s.profile == "" {
		return errors.New("missing local audit directory")
	}
	name := filepath.Join(s.profile, "lab-operations.jsonl")
	mutex := flock.New(name + ".lock")
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	locked, err := mutex.TryLockContext(ctx, 25*time.Millisecond)
	if err != nil {
		return err
	}
	if !locked {
		return errors.New("local audit file is busy")
	}
	defer mutex.Unlock()
	// Keep credentials, raw device output, command text and paths out of the persistent record.
	const rotationLimit = 4 << 20
	if info, err := os.Lstat(name); err == nil {
		if !info.Mode().IsRegular() {
			return errors.New("invalid local audit file")
		}
		if info.Size() >= rotationLimit {
			if err := os.Rename(name, name+".previous"); err != nil {
				return err
			}
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	file, err := os.OpenFile(name, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	entry := labAuditRecord{At: time.Now().UTC(), Contest: s.contest, SiteID: s.siteID, ID: task.id, Action: task.action,
		Operator: task.actor, State: state, Targets: task.targets}
	for _, result := range results {
		entry.Result = append(entry.Result, labAuditOutcome{result.AssetID, result.Status, result.Code, result.ExitCode})
	}
	if err := json.NewEncoder(file).Encode(entry); err != nil {
		return err
	}
	return file.Sync()
}
