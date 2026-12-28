package labfile

import (
	"bytes"
	"fmt"
	"html/template"
	"strings"
	"unicode"
	"unicode/utf8"
)

type DeskLabels struct {
	SiteName     string    `json:"-"`
	SiteRevision int64     `json:"siteRevision"`
	Title        string    `json:"title"`
	English      string    `json:"english"`
	Version      int       `json:"version"`
	Rows         []SeatRow `json:"rows"`
}

// Leave space for CJK fallback fonts. Each field has an independent budget,
// so a long translation never makes an ordinary seat number harder to read.
func points(text string, limit, height int) int {
	units := 0
	for _, r := range text {
		switch {
		case r == ' ':
			units += 4
		case r < 128 && (unicode.IsDigit(r) || unicode.IsLower(r)):
			units += 7
		case r < 128:
			units += 10
		default:
			units += 11
		}
	}
	for size := limit; size > 6; size-- {
		width := 4660 / size
		lines := (units + width - 1) / width
		if lines*size*12 <= height*10 {
			return size
		}
	}
	return 6
}

func shortSeat(key string) string {
	area, n, ok := strings.Cut(key, "-")
	if !ok || strings.IndexFunc(area, unicode.IsDigit) >= 0 {
		return key
	}
	return area + strings.TrimPrefix(n, "0")
}

var labelTemplate = template.Must(template.New("labels").Funcs(template.FuncMap{"pt": points, "shortSeat": shortSeat}).Parse(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{.Title}} · 桌签 · 第 {{.Version}} 版</title>
<style>
@page {size:A4 portrait;margin:9mm 10mm}
* {box-sizing:border-box}
body {margin:0 auto;color:#000;background:#fff;font-family:Arial,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif}
article {margin:auto;width:190mm;height:138mm;break-inside:avoid;display:flex;flex-direction:column;align-items:stretch;text-align:center;padding:6mm 9mm;line-height:1.16;overflow-wrap:anywhere}
article:nth-child(odd) {border-bottom:1px dashed #000}
article:nth-child(even) {break-after:page}
article:last-of-type {break-after:auto}
header {display:flex;flex-direction:column;justify-content:center;height:25mm;gap:1mm;border-bottom:1.2pt solid #000}
main {flex:1;display:flex;flex-direction:column;justify-content:center;gap:1.5mm}
b {font-weight:800;font-variant-numeric:tabular-nums}
footer {border-top:.65pt solid #000;display:flex;align-items:center;justify-content:space-between;gap:5mm;height:15mm;text-align:left}
small {font-size:9pt;flex:none}
@media screen {body{background:#eee}article{margin:6mm auto;background:white}}
</style></head><body>
{{range .Rows}}<article>
<header><strong style="font-size:{{pt $.Title 18 30}}pt">{{$.Title}}</strong>
{{if $.English}}<div lang="en" style="font-size:{{pt $.English 13 28}}pt">{{$.English}}</div>{{end}}</header>
<main><b style="font-size:{{pt .Seat 86 106}}pt">{{shortSeat .Seat}}</b>
{{if .Name}}<strong style="font-size:{{pt .Name 34 56}}pt">{{.Name}}</strong>{{end}}
{{if .English}}<div lang="en" style="font-size:{{pt .English 21 42}}pt">{{.English}}</div>{{end}}</main>
<footer><span style="font-size:{{pt .School 16 28}}pt">{{.School}}</span>{{if $.SiteName}}<strong style="font-size:{{pt $.SiteName 14 20}}pt">{{$.SiteName}}</strong>{{end}}<small>座位表 · 第 {{$.Version}} 版</small></footer>
</article>{{end}}
</body></html>`))

func ExportLabels(labels DeskLabels) ([]byte, error) {
	if labels.Version < 1 || len(labels.Rows) < 1 || len(labels.Rows) > maxRows {
		return nil, fmt.Errorf("请先发布含有已排座队伍的座位表")
	}
	seen := make(map[string]bool, len(labels.Rows))
	for _, row := range labels.Rows {
		if !validSeat(row.Seat) || !strings.HasPrefix(row.Seat, row.Area+"-") || seen[strings.ToUpper(row.Seat)] {
			return nil, fmt.Errorf("座位号无效或重复，请核对已发布的座位表")
		}
		seen[strings.ToUpper(row.Seat)] = true
		for _, v := range []string{row.Name, row.English, row.School, labels.Title, labels.English, labels.SiteName} {
			if !utf8.ValidString(v) || utf8.RuneCountInString(v) > 256 || strings.IndexFunc(v, unicode.IsControl) >= 0 {
				return nil, fmt.Errorf("请检查比赛名称、队名和学校长度及控制字符")
			}
		}
	}
	var output bytes.Buffer
	if err := labelTemplate.Execute(&output, labels); err != nil {
		return nil, err
	}
	if output.Len() > MaxInputBytes {
		return nil, fmt.Errorf("桌签内容过多，请缩短队名或赛名")
	}
	return output.Bytes(), nil
}
