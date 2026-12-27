package labfile

import (
	"fmt"
	"strings"
)

// Maps are tied to the sheet order and column positions of a specific file.
// Unknown column contents are never copied into preview data.
type ColumnMapping struct {
	Kind   string   `json:"kind"`
	Fields []string `json:"fields"`
}
type Header struct {
	Label   string `json:"label"`
	Blocked bool   `json:"blocked,omitempty"`
}
type SheetMapping struct {
	ColumnMapping
	Sheet   string   `json:"sheet"`
	Headers []Header `json:"headers"`
}
type MappedResult struct {
	Result
	Sheets []SheetMapping `json:"sheets"`
	Token  string         `json:"sourceToken,omitempty"`
}

func privateColumn(name string) bool {
	for _, word := range []string{"密码", "口令", "密钥", "凭证", "password", "passwd", "passcode", "secret", "token"} {
		if strings.Contains(name, word) {
			return true
		}
	}
	return name == "pwd" || name == "pin"
}

// MapColumns always re-parses the source. It uses the same row diagnostics as
// Parse, including formula detection and conflicts across worksheets.
func MapColumns(name string, data []byte, mapping []ColumnMapping) (MappedResult, error) {
	out := MappedResult{Result: Result{Areas: []Area{}, Teams: []Team{}, Issues: []Issue{}}}
	tables, err := readTables(name, data)
	if err != nil {
		return out, err
	}
	if mapping != nil && len(mapping) != len(tables) {
		return out, fmt.Errorf("表格已变化，请重新选择文件")
	}
	seen := map[string]bool{}
	for i, t := range tables {
		if len(t.rows) == 0 {
			return out, fmt.Errorf("%s缺少表头", sheetLabel(t.sheet))
		}
		header := t.rows[0]
		kind := t.kind
		if kind == auto {
			kind = inferKind(header.cells)
		}
		layout := SheetMapping{Sheet: t.sheet}
		if kind == areaTable {
			layout.Kind = "area"
		} else {
			layout.Kind = "team"
		}
		if mapping != nil {
			if len(mapping[i].Fields) != len(header.cells) {
				return out, fmt.Errorf("表格列数已改变，请重新导入")
			}
			layout.Kind = mapping[i].Kind
		}
		if (layout.Kind != "area" && layout.Kind != "team") || seen[layout.Kind] {
			return out, fmt.Errorf("请核对工作表类型，区域和队伍各保留一张")
		}
		seen[layout.Kind] = true
		fields, aliases := teamFields, teamHeaders
		t.kind = teamTable
		if layout.Kind == "area" {
			fields, aliases = areaFields, areaHeaders
			t.kind = areaTable
		}
		count := 0
		for j, c := range header.cells {
			normalized := normalizeHeader(c.value)
			blocked := privateColumn(normalized) || c.formula
			label := strings.TrimSpace(c.value)
			if c.formula {
				label = "公式列"
			}
			if runes := []rune(label); len(runes) > 96 {
				label = string(runes[:95]) + "…"
			}
			field := aliases[normalized]
			if blocked {
				field = ""
			}
			if mapping != nil {
				field = mapping[i].Fields[j]
			}
			if field != "" && (blocked || len(fields[field]) == 0) {
				return out, fmt.Errorf("第 %d 列不能映射为所选字段", j+1)
			}
			layout.Headers = append(layout.Headers, Header{Label: label, Blocked: blocked})
			layout.Fields = append(layout.Fields, field)
			header.cells[j] = cell{}
			if field != "" {
				header.cells[j].value = fields[field][0]
				count++
			}
		}
		out.Sheets = append(out.Sheets, layout)
		if count == 0 {
			out.issue(Source{Sheet: t.sheet, Row: header.number}, "", "unmapped", "error", "尚未识别表头，请在「调整对应列」中指定列名", 0)
			continue
		}
		if err := out.addTable(t); err != nil {
			return out, err
		}
	}
	out.checkConflicts()
	return out, nil
}
