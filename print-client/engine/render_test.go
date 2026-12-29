package engine

import (
	"bytes"
	"compress/zlib"
	"encoding/json"
	"io"
	"strings"
	"sync"
	"testing"
)

// Source runs are shared across pages and should remain intact even if
// wrapping splits a token that follows several whole tokens.
func TestMixedRunsStayImmutable(t *testing.T) {
	runs := [][2]string{{"k", "if"}, {"", " ("}, {"c", "中英Abc() \\🖨，" + "后半段"}, {"", ")"}}
	before, _ := json.Marshal(runs)
	lines := appendWrapped(nil, runs, 12, 10, 41)
	var text strings.Builder
	for _, line := range lines {
		page := Page{}
		for _, run := range line.runs {
			segments(&page, 0, 0, styleFor(run[0], 10), run[1])
			text.WriteString(run[1])
		}
		if len(page.Texts) != line.texts {
			t.Fatalf("estimated %d segments, rendered %d", line.texts, len(page.Texts))
		}
	}
	after, _ := json.Marshal(runs)
	if !bytes.Equal(before, after) || text.String() != "if (中英Abc() \\🖨，后半段)" {
		t.Fatalf("input changed from %s to %s, output %q", before, after, text.String())
	}
	if got := string(appendLatin(nil, "(a)\\é\t")); got != "(\\(a\\)\\\\\xe9 )" {
		t.Errorf("WinAnsi text: %q", got)
	}
	if got := string(appendCJK(nil, "中英🖨")); got != "<4E2D82F1FF1F>" {
		t.Errorf("UCS-2 text: %q", got)
	}
}

func TestDistinctPagesAndConcurrentPDFStreams(t *testing.T) {
	// Compare decompressed content. Deflate's representation can differ
	// between Go versions, but all page streams must stand alone.
	var wg sync.WaitGroup
	for _, label := range []string{"A-03", "A-18", "B-12", "C-27"} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pages := []Page{{Texts: []TextOp{{X: 10, Y: 20, Style: Style{Size: 10}, Text: label}}},
				{Texts: []TextOp{{X: 20, Y: 30, Style: Style{Size: 12, Bold: true, Italic: true}, Text: "座位", Wide: true}}}}
			want := []string{
				"BT 0.00 g 0.00 G 0 Tr 0.30 w /F1 10.00 Tf 1 0 0.00 1 10.00 821.89 Tm (" + label + ") Tj ET\n",
				"BT 0.00 g 0.00 G 2 Tr 0.36 w /F9 12.00 Tf 1 0 0.20 1 20.00 811.89 Tm <5EA74F4D> Tj ET\n",
			}
			for i := 0; i < 8; i++ {
				pdf := WritePDF(pages, A4, label)
				parts := bytes.Split(pdf, []byte("\nstream\n"))
				if len(parts) != 3 {
					t.Errorf("expected two streams, got %d", len(parts)-1)
					return
				}
				for index, part := range parts[1:] {
					r, err := zlib.NewReader(bytes.NewReader(part))
					if err != nil {
						t.Error(err)
						return
					}
					data, err := io.ReadAll(r)
					closeErr := r.Close()
					if err != nil || closeErr != nil || string(data) != want[index] {
						t.Errorf("page %s/%d: %q (%v/%v)", label, index, data, err, closeErr)
						return
					}
				}
			}
		}()
	}
	wg.Wait()
}
