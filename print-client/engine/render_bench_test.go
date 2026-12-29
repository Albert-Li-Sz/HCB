package engine

import (
	"runtime"
	"strconv"
	"testing"
)

// Run this same file in both checkouts with
// go test -run '^$' -bench '^BenchmarkPrint' -benchmem -count=5 ./engine
// Jobs are already decoded, as they would be after a successful queue poll.
// Include actual pagination, line numbers, fonts and PDF compression; never
// submit to CUPS, a Windows driver or the network.
func submission() Job {
	job := sampleJob()
	job.Title = "星火队 · 座位 A-01 · tree.cpp"
	job.Header.Rows = [][2]string{
		{"学校", "示例大学"}, {"文件", "tree.cpp"}, {"语言", "C++"}, {"行数", "200"},
	}
	job.Lines = make([][][2]string, 200)
	for i := range job.Lines {
		n := strconv.Itoa(i)
		switch i % 5 {
		case 0:
			job.Lines[i] = [][2]string{{"c", "// 处理第 " + n + " 个区间，合并左右子树的统计结果。"}}
		case 1:
			job.Lines[i] = [][2]string{{"k", "for"}, {"", " ("}, {"k", "int"}, {"", " v : adj["}, {"n", n}, {"", "]) {"}}
		case 2:
			job.Lines[i] = [][2]string{{"", "    "}, {"k", "if"}, {"", " (parent[v] == u) sum[u] += sum[v];"}}
		case 3:
			job.Lines[i] = [][2]string{{"", "    cout << "}, {"s", `"value: "`}, {"", " << sum[u] << "}, {"s", `'\n'`}, {"", ";"}}
		case 4:
			job.Lines[i] = [][2]string{{"", "}"}}
		}
	}
	return job
}

func BenchmarkPrint(b *testing.B) {
	for _, tc := range []struct {
		name string
		job  Job
	}{{"A4Sample", sampleJob()}, {"A4Code200", submission()}} {
		b.Run(tc.name, func(b *testing.B) {
			job := tc.job
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				pdf := WritePDF(Layout(job, A4), A4, job.Title)
				runtime.KeepAlive(pdf)
			}
		})
	}
	b.Run("Receipt80", func(b *testing.B) {
		r := sampleReceipt("driver")
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			pdf, _ := ReceiptPDF(r, "气球 · A-12")
			runtime.KeepAlive(pdf)
		}
	})
	b.Run("LayoutCode200", func(b *testing.B) {
		job := submission()
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			runtime.KeepAlive(Layout(job, A4))
		}
	})
}
