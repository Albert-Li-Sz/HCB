package labfile

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestDelimitedPreview(t *testing.T) {
	table := "\xef\xbb\xbf\n中文队名（必填）\tTeam Name En\t学校\t参赛账号\t账号处理\t参赛资格\t区域\t完整座位号\t队员一\t队员二\t教练\t密码\n" +
		"星河\tGalaxy\t测试大学\t00017\t关联已有\t正式\tA\tA-01\t甲\t乙\t刘老师\tnever-import\n\n" +
		"流星\tMeteor\t测试大学\t00017\t新建并报名\t打星\tB\tA-01\t丙\t\t王老师\n"
	result, err := Parse("", []byte(table))
	if err != nil {
		t.Fatal(err)
	}
	want := Team{
		Name: "星河", English: "Galaxy", School: "测试大学", Username: "00017",
		Account: "关联已有", Rank: "正式", Area: "A", Seat: "A-01",
		Members: []string{"甲", "乙"}, Coach: "刘老师", Source: Source{Row: 3},
	}
	if len(result.Teams) != 2 || !reflect.DeepEqual(result.Teams[0], want) || result.Teams[1].Row != 5 {
		t.Fatalf("unexpected teams: %+v", result.Teams)
	}
	assertIssue(t, result, "duplicate_username", 5, 3)
	assertIssue(t, result, "duplicate_seat", 5, 3)
	assertIssue(t, result, "area_mismatch", 5, 0)
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(encoded), "never-import") || !strings.Contains(string(encoded), `"areas":[]`) {
		t.Fatalf("unexpected preview JSON: %s", encoded)
	}
}

func TestLocalColumnMapping(t *testing.T) {
	data := []byte("参赛名称,教务登录名,英文简称,初始密码,备注\n星河,0003,Galaxy,not-for-preview,private-cell\n")
	first, err := MapColumns("roster.csv", data, nil)
	if err != nil || len(first.Sheets) != 1 || !first.Sheets[0].Headers[3].Blocked {
		t.Fatal("missing local mapping", err)
	}
	assertIssue(t, first.Result, "unmapped", 1, 0)
	fields := []ColumnMapping{{Kind: "team", Fields: []string{"name", "username", "english", "", ""}}}
	mapped, err := MapColumns("roster.csv", data, fields)
	if err != nil || len(mapped.Teams) != 1 || mapped.Teams[0].Name != "星河" || mapped.Teams[0].Username != "0003" || mapped.Teams[0].English != "Galaxy" {
		t.Fatal("unexpected remap", err)
	}
	raw, _ := json.Marshal(mapped)
	if strings.Contains(string(raw), "not-for-preview") || strings.Contains(string(raw), "private-cell") {
		t.Fatal("unknown or blocked column leaked")
	}
	fields[0].Fields[3] = "coach"
	if _, err := MapColumns("roster.csv", data, fields); err == nil {
		t.Fatal("mapped a password column")
	}
	fields[0].Fields[3] = ""
	fields[0].Fields[4] = "name"
	dup, err := MapColumns("roster.csv", data, fields)
	if err != nil {
		t.Fatal(err)
	}
	assertIssue(t, dup.Result, "duplicate_column", 1, 0)
	area, err := MapColumns("", []byte("楼宇简称\t工位总数\nAA\t20\n"), []ColumnMapping{{Kind: "area", Fields: []string{"code", "count"}}})
	if err != nil || len(area.Areas) != 1 || area.Areas[0].Code != "AA" || area.Areas[0].Count != 20 {
		t.Fatal("manual area choice", err)
	}
}

func TestDelimitedAreaAndUnicodeText(t *testing.T) {
	for _, input := range []struct {
		name string
		data []byte
	}{
		{"areas.csv", []byte("Area Code,Area Name,Start,Seat Count,Reserved Seats,Disabled\n01,机房,2,4,\"01-02,01-03\",01-05\n")},
		{"areas.csv", []byte("Area Code;Area Name;Start;Seat Count;Reserved Seats;Disabled\n01;机房;2;4;01-02、01-03;01-05\n")},
		{"unicode.txt", utf16LE("区域编号\t区域名称\t起始序号\t座位数量\t备用座位号\t停用座位号\r\n01\t机房\t2\t4\t01-02、01-03\t01-05\r\n")},
	} {
		result, err := Parse(input.name, input.data)
		if err != nil {
			t.Fatal(err)
		}
		want := Area{Code: "01", Name: "机房", Start: 2, Count: 4, Reserved: []string{"01-02", "01-03"}, Disabled: []string{"01-05"}, Source: Source{Row: 2}}
		if len(result.Areas) != 1 || !reflect.DeepEqual(result.Areas[0], want) || len(result.Issues) != 0 {
			t.Fatalf("unexpected area preview: %+v", result)
		}
	}
}

func TestXLSXTemplateLayout(t *testing.T) {
	area := sheet(
		row(1, inline("A1", "区域编号"), inline("B1", "区域名称"), inline("C1", "起始序号"), inline("D1", "座位数量"), inline("E1", "备用座位号")),
		row(3, inline("A3", "a"), inline("B3", "机房"), cellXML("C3", "", "<v>1</v>"), cellXML("D3", "", "<v>32</v>"), inline("E3", "A-02")),
	)
	teams := sheet(
		row(1, inline("A1", "中文队名"), inline("B1", "英文队名"), inline("D1", "参赛账号"), inline("F1", "参赛资格"), inline("G1", "区域编号"), inline("H1", "指定座位号"), inline("I1", "队员一")),
		row(7, cellXML("A7", "s", "<v>0</v>"), cellXML("B7", "str", "<f>CONCAT(&quot;hidden&quot;)</f><v>不可信的缓存结果</v>"), inline("D7", "00023"), inline("F7", "打星"), inline("G7", "A"), inline("H7", "a-01"), inline("I7", "队员")),
		row(8, inline("A8", "测试"), cellXML("D8", "", "<v>32</v>"), inline("H8", "A-02")),
		row(300, cellXML("A300", "", "")),
	)
	files := workbookFiles(area, teams, "<ignore-broken-example")
	files["xl/sharedStrings.xml"] = `<sst><si><r><t>星</t></r><r><t>河</t></r><rPh><t>不要导入拼音</t></rPh></si></sst>`
	result, err := Parse("roster.xlsx", zipBytes(t, files))
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Areas) != 1 || result.Areas[0].Row != 3 || result.Areas[0].Code != "A" {
		t.Fatalf("unexpected areas: %+v", result.Areas)
	}
	if len(result.Teams) != 2 {
		t.Fatalf("unexpected teams: %+v", result.Teams)
	}
	first := result.Teams[0]
	if first.Name != "星河" || first.English != "" || first.Username != "00023" || first.Rank != "打星" ||
		first.Seat != "A-01" || first.Sheet != "队伍" || first.Row != 7 || !reflect.DeepEqual(first.Members, []string{"队员"}) {
		t.Fatalf("unexpected team: %+v", first)
	}
	assertIssue(t, result, "formula", 7, 0)
	assertIssue(t, result, "numeric_identifier", 8, 0)
	assertIssue(t, result, "unavailable_seat", 8, 0)
}

func TestRejectExternalWorkbookAndOversize(t *testing.T) {
	files := workbookFiles("<worksheet/>", "<worksheet/>", "")
	files["xl/_rels/workbook.xml.rels"] = strings.Replace(files["xl/_rels/workbook.xml.rels"], "</Relationships>",
		`<Relationship Id="outside" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="https://example.invalid/sheet.xlsx" TargetMode="External"/></Relationships>`, 1)
	if _, err := Parse("outside.xlsx", zipBytes(t, files)); err == nil || !strings.Contains(err.Error(), "外部") {
		t.Fatalf("expected external data rejection, got %v", err)
	}
	files = workbookFiles("", "", "")
	files["oversize.xml"] = strings.Repeat("0", maxZIPContent+1)
	if _, err := Parse("oversize.xlsx", zipBytes(t, files)); err == nil || !strings.Contains(err.Error(), "体积") {
		t.Fatalf("expected archive size rejection, got %v", err)
	}
}

func TestProjectTemplate(t *testing.T) {
	result, err := Parse("roster.xlsx", RosterTemplate())
	if err != nil || len(result.Areas) != 0 || len(result.Teams) != 0 || len(result.Issues) != 0 {
		t.Fatalf("blank template or its example was imported: %+v, %v", result, err)
	}
}

func TestPrintableDeskLabels(t *testing.T) {
	plan := DeskLabels{Title: "示例比赛", English: "Contest", Version: 1, Rows: []SeatRow{
		{Area: "A", Seat: "A-01", Name: "甲队", English: "<script>alert(1)</script>"},
		{Area: "AA", Seat: "AA-01", Name: "乙队", School: "A & B"},
	}}
	if shortSeat("A-20") != "A20" || shortSeat("A1-01") != "A1-01" {
		t.Fatal("ambiguous seat prefix")
	}
	raw, err := ExportLabels(plan)
	if err != nil || !bytes.Contains(raw, []byte(">A1</b>")) || bytes.Count(raw, []byte("<article>")) != 2 || bytes.Contains(raw, []byte("<script>")) ||
		!bytes.Contains(raw, []byte("A &amp; B")) || !bytes.Contains(raw, []byte("第 1 版")) || bytes.Contains(raw, []byte("ZgotmplZ")) {
		t.Fatal("wrong label count, title or escaping", err)
	}
	for _, seat := range []string{"A-01", "AA-1", "A01", "B-01", ""} {
		plan.Rows[1].Seat = seat
		if _, err := ExportLabels(plan); err == nil {
			t.Fatalf("accepted %q", seat)
		}
	}
}

func TestExportSiteCSV(t *testing.T) {
	output, err := ExportSiteCSV([]SeatRow{{Seat: "A-01", Area: "A"}}, "=东校区")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(bytes.NewReader(output)).ReadAll()
	if err != nil || len(rows) != 2 || len(rows[0]) != 6 || rows[0][5] != "考点" ||
		rows[1][1] != "A-01" || rows[1][5] != "'=东校区" {
		t.Fatalf("incorrect site seat export %#v %v", rows, err)
	}
}

func TestExportCSV(t *testing.T) {
	output, err := ExportCSV([]SeatRow{
		{Area: "01", Seat: "01-02", Name: "普通队,\"三\"", English: " \t=1+1", School: "\uFEFF＋1"},
		{Area: "B", Seat: "B-01", Name: "\t风险", English: "@SUM(1,2)", School: "安全学校"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(output, []byte("\xef\xbb\xbf")) || !bytes.HasSuffix(output, []byte("\r\n")) {
		t.Fatalf("unexpected framing: %q", output)
	}
	rows, err := csv.NewReader(bytes.NewReader(output[3:])).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{"区域编号", "完整座位号", "中文队名", "英文队名", "学校"},
		{"01", "01-02", "普通队,\"三\"", "' \t=1+1", "'\uFEFF＋1"},
		{"B", "B-01", "'\t风险", "'@SUM(1,2)", "安全学校"},
	}
	if !reflect.DeepEqual(rows, want) {
		t.Fatalf("unexpected export: %q", rows)
	}
}

func assertIssue(t *testing.T, result Result, code string, row, related int) {
	t.Helper()
	for _, issue := range result.Issues {
		if issue.Code == code && issue.Row == row && issue.RelatedRow == related {
			return
		}
	}
	t.Errorf("missing %s for row %d related to %d: %+v", code, row, related, result.Issues)
}

func utf16LE(value string) []byte {
	result := []byte{0xff, 0xfe}
	for _, unit := range utf16.Encode([]rune(value)) {
		result = binary.LittleEndian.AppendUint16(result, unit)
	}
	return result
}

func workbookFiles(areas, teams, example string) map[string]string {
	return map[string]string{
		"_rels/.rels":                `<Relationships><Relationship Id="book" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
		"xl/workbook.xml":            `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="区域" r:id="areas"/><sheet name="队伍" r:id="teams"/><sheet name="填写示例" r:id="ignore"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="areas" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/areas.xml"/><Relationship Id="teams" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/teams.xml"/><Relationship Id="ignore" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/example.xml"/><Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
		"xl/worksheets/areas.xml":    areas,
		"xl/worksheets/teams.xml":    teams,
		"xl/worksheets/example.xml":  example,
		"xl/sharedStrings.xml":       `<sst/>`,
	}
}

func sheet(rows ...string) string {
	return "<worksheet><sheetData>" + strings.Join(rows, "") + "</sheetData></worksheet>"
}

func row(number int, columns ...string) string {
	return "<row r=\"" + strconv.Itoa(number) + "\">" + strings.Join(columns, "") + "</row>"
}

func inline(ref, value string) string {
	return cellXML(ref, "inlineStr", "<is><t>"+value+"</t></is>")
}

func cellXML(ref, cellType, body string) string {
	return "<c r=\"" + ref + "\" t=\"" + cellType + "\">" + body + "</c>"
}

func zipBytes(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for name, data := range files {
		file, err := writer.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := file.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}
