package labfile

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"testing"
)

// A hall-sized, bilingual export including mixed area codes. Exercise the
// complete validator and HTML renderer, leaving UI and filesystem out of scope.
func venueLabels(count int) DeskLabels {
	plan := DeskLabels{
		Version: 3, Title: "程序设计竞赛 · 区域赛决赛", English: "Regional Programming Contest Finals",
		SiteName: "东校区 · 综合体育馆", Rows: make([]SeatRow, count),
	}
	areas := []string{"A", "B", "C", "E2"}
	for i := range plan.Rows {
		area := areas[i%len(areas)]
		plan.Rows[i] = SeatRow{
			Area: area, Seat: fmt.Sprintf("%s-%02d", area, i/len(areas)+1),
			Name: fmt.Sprintf("向海而行 · 第 %d 队", i+1), English: fmt.Sprintf("Algorithms & C++ <%d>", i+1),
			School: fmt.Sprintf("示例大学 %03d", i%135+1),
		}
	}
	return plan
}

func BenchmarkExportLabels(b *testing.B) {
	plan := venueLabels(800)
	reference, err := ExportLabels(plan)
	if err != nil || bytes.Count(reference, []byte("<article>")) != len(plan.Rows) {
		b.Fatal("missing labels", err)
	}
	b.Logf("HTML %d bytes, sha256 %x", len(reference), sha256.Sum256(reference))
	b.ReportAllocs()
	for b.Loop() {
		out, err := ExportLabels(plan)
		if err != nil || len(reference) != len(out) {
			b.Fatal("invalid export", err)
		}
	}
}
