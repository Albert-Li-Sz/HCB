package labremote

import (
	"context"
	"errors"
	"io"
	"sync"
	"time"
)

type Size struct {
	Cols int `json:"cols"`
	Rows int `json:"rows"`
}

func (size Size) valid() bool {
	return size.Cols >= 1 && size.Cols <= 500 && size.Rows >= 1 && size.Rows <= 200
}

type Terminal struct {
	session session
	input   io.WriteCloser
	cancel  context.CancelFunc
	done    chan struct{}
	result  Result
}

type lockedWriter struct {
	sync.Mutex
	io.Writer
}

func (w *lockedWriter) Write(data []byte) (int, error) {
	w.Lock()
	defer w.Unlock()
	return w.Writer.Write(data)
}

// OpenTerminal starts one PTY on one approved asset. The caller must cancel the
// context or close the terminal when the tab or its authorization scope ends.
func (c *Client) OpenTerminal(parent context.Context, assetID string, size Size, output io.Writer) (*Terminal, error) {
	asset, ok := c.assets[assetID]
	if !ok {
		return nil, errors.New("terminal target is outside the authorized asset inventory")
	}
	if !size.valid() || output == nil {
		return nil, errors.New("terminal requires a valid size and output stream")
	}
	ctx, cancel := c.operationContext(parent)
	if err := ctx.Err(); err != nil {
		cancel()
		return nil, err
	}
	timer := time.AfterFunc(handshakeTimeout, cancel)
	defer timer.Stop()

	conn, err := c.connect(ctx, asset)
	if err != nil {
		cancel()
		return nil, err
	}
	keep := false
	defer func() {
		if !keep {
			cancel()
			_ = conn.Close()
		}
	}()
	s, err := conn.Session()
	if err != nil {
		return nil, err
	}
	writer := &lockedWriter{Writer: output}
	s.Output(writer, writer)
	input, err := s.StdinPipe()
	if err != nil {
		return nil, err
	}
	if err := s.RequestPty("xterm-256color", size.Rows, size.Cols, nil); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := s.Shell(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	terminal := &Terminal{session: s, input: input, cancel: cancel, done: make(chan struct{})}
	keep = true
	go func() {
		defer close(terminal.done)
		defer cancel()
		defer conn.Close()
		terminal.result = sessionResult(ctx, assetID, s.Wait())
	}()
	return terminal, nil
}

func (t *Terminal) Write(data []byte) (int, error) {
	return t.input.Write(data)
}

func (t *Terminal) Resize(size Size) error {
	if !size.valid() {
		return errors.New("invalid terminal dimensions")
	}
	return t.session.WindowChange(size.Rows, size.Cols)
}

func (t *Terminal) Close() error {
	t.cancel()
	return nil
}

func (t *Terminal) Wait() Result {
	<-t.done
	return t.result
}
