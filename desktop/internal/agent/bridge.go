package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path/filepath"
	"time"

	"github.com/Albert-Li-Sz/HCB/desktop/internal/station"
	"github.com/gofrs/flock"
)

// Closing a window closes its private bridge, never the background service.
// The random service credential, pairing code and print bodies never appear
// on a command line. Only user actions cross the pipe, one JSON line each.
func Bridge(ctx context.Context, dir string, input io.Reader, output io.Writer) error {
	lines := bufio.NewScanner(input)
	lines.Buffer(make([]byte, 1024), 16<<10)
	encoder := json.NewEncoder(output)
	for lines.Scan() {
		var req request
		var result reply
		if json.Unmarshal(lines.Bytes(), &req) != nil {
			result.Error = "工作台请求格式错误"
		} else {
			v, err := dispatch(ctx, dir, req)
			result.View = v
			if err != nil {
				result.Error = err.Error()
			}
		}
		if err := encoder.Encode(result); err != nil {
			return err
		}
		if result.Error == "" && (req.Action == "stop" || req.Action == "stopForUpgrade") {
			return nil
		}
	}
	return lines.Err()
}

func dispatch(ctx context.Context, dir string, req request) (station.View, error) {
	switch req.Action {
	case "inspectPair":
		return station.PairTarget(req.Argument)
	case "boot", "restart":
		if err := Ensure(ctx, dir); err != nil {
			return station.View{}, err
		}
		req.Action = "snapshot"
	case "snapshot", "pair", "disconnect", "demo", "pause", "resume", "refresh", "sample", "sampleChecked", "stop", "stopForUpgrade":
	default:
		return station.View{}, errors.New("未知工作台操作")
	}
	v, err := Request(ctx, dir, req.Action, req.Argument)
	if err != nil || (req.Action != "stop" && req.Action != "stopForUpgrade") {
		return v, err
	}
	// A Windows update can only replace the worker after it closes SQLite
	// and exits. Wait for the service lock, not just the HTTP response.
	lock := flock.New(filepath.Join(dir, "station.lock"))
	defer lock.Close()
	timeout, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	ok, err := lock.TryLockContext(timeout, 60*time.Millisecond)
	if !ok || err != nil {
		return v, errors.New("后台仍在退出，请稍后重试")
	}
	return v, nil
}
