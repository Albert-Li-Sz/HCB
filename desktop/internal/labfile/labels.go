package labfile

import (
	"bytes"
	"fmt"
	"html/template"
	"strconv"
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

var labelTemplate = template.Must(template.New("labels").Funcs(template.FuncMap{"pt": points}).Parse(`<!doctype html>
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
{{define "header"}}<article>
<header><strong style="font-size:{{pt .Title 18 30}}pt">{{.Title}}</strong>
{{if .English}}<div lang="en" style="font-size:{{pt .English 13 28}}pt">{{.English}}</div>{{end}}</header>
{{end}}{{define "footer"}}{{if .SiteName}}<strong style="font-size:{{pt .SiteName 14 20}}pt">{{.SiteName}}</strong>{{end}}<small>座位表 · 第 {{.Version}} 版</small></footer>
</article>{{end}}`))

func validLabelText(fields ...string) bool {
	for _, v := range fields {
		if !utf8.ValidString(v) || utf8.RuneCountInString(v) > 256 || strings.IndexFunc(v, unicode.IsControl) >= 0 {
			return false
		}
	}
	return true
}

// Only an integer font size goes inside the fixed style attribute. User input
// always goes into a text node. Match html/template's extra escaping of '+'.
func writeLabelText(out *bytes.Buffer, size int, text string) {
	out.WriteString(strconv.Itoa(size))
	out.WriteString(`pt">`)
	out.WriteString(strings.ReplaceAll(template.HTMLEscapeString(text), "+", "&#43;"))
}

func ExportLabels(labels DeskLabels) ([]byte, error) {
	if labels.Version < 1 || len(labels.Rows) < 1 || len(labels.Rows) > maxRows {
		return nil, fmt.Errorf("请先发布含有已排座队伍的座位表")
	}
	if !validLabelText(labels.Title, labels.English, labels.SiteName) {
		return nil, fmt.Errorf("请检查比赛和考点名称的长度及控制字符")
	}

	// Contest headers, site names, and version marks are identical across
	// the hall. Resolve their typography and escaping once for this file.
	var output, header, footer bytes.Buffer
	if err := labelTemplate.ExecuteTemplate(&header, "header", labels); err != nil {
		return nil, err
	}
	if err := labelTemplate.ExecuteTemplate(&footer, "footer", labels); err != nil {
		return nil, err
	}
	output.Grow(min(MaxInputBytes, 2048+(header.Len()+footer.Len()+320)*len(labels.Rows)))
	if err := labelTemplate.Execute(&output, labels); err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(labels.Rows))
	for _, row := range labels.Rows {
		if !validSeat(row.Seat) || !strings.HasPrefix(row.Seat, row.Area+"-") || seen[strings.ToUpper(row.Seat)] {
			return nil, fmt.Errorf("座位号无效或重复，请核对已发布的座位表")
		}
		seen[strings.ToUpper(row.Seat)] = true
		if !validLabelText(row.Name, row.English, row.School) {
			return nil, fmt.Errorf("请检查队名和学校长度及控制字符")
		}
		output.Write(header.Bytes())
		output.WriteString(`<main><b style="font-size:`)
		writeLabelText(&output, points(row.Seat, 86, 106), shortSeat(row.Seat))
		output.WriteString("</b>\n")
		if row.Name != "" {
			output.WriteString(`<strong style="font-size:`)
			writeLabelText(&output, points(row.Name, 34, 56), row.Name)
			output.WriteString("</strong>")
		}
		output.WriteByte('\n')
		if row.English != "" {
			output.WriteString(`<div lang="en" style="font-size:`)
			writeLabelText(&output, points(row.English, 21, 42), row.English)
			output.WriteString("</div>")
		}
		output.WriteString(`</main>
<footer><span style="font-size:`)
		writeLabelText(&output, points(row.School, 16, 28), row.School)
		output.WriteString("</span>")
		output.Write(footer.Bytes())
		if output.Len()+len(labelEnd) > MaxInputBytes {
			return nil, fmt.Errorf("桌签内容过多，请缩短队名或赛名")
		}
	}
	output.WriteString(labelEnd)
	return output.Bytes(), nil
}

const labelEnd = "\n</body></html>"
