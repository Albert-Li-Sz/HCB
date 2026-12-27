package labfile

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

// SeatRow holds only public fields from the published seat schedule.
type SeatRow struct {
	Area    string `json:"area"`
	Seat    string `json:"seat"`
	Name    string `json:"name"`
	English string `json:"english"`
	School  string `json:"school"`
}

// ExportCSV produces a UTF-8 BOM CSV for Excel or other spreadsheet apps.
func ExportCSV(rows []SeatRow) ([]byte, error) {
	if len(rows) > maxRows {
		return nil, fmt.Errorf("座位表不能超过 %d 行", maxRows)
	}
	var output bytes.Buffer
	output.WriteString("\xef\xbb\xbf")
	writer := csv.NewWriter(&output)
	writer.UseCRLF = true
	if err := writer.Write([]string{"区域编号", "完整座位号", "中文队名", "英文队名", "学校"}); err != nil {
		return nil, err
	}
	for index, row := range rows {
		values := []string{row.Area, row.Seat, row.Name, row.English, row.School}
		for i, value := range values {
			if !utf8.ValidString(value) || strings.ContainsRune(value, 0) || len(value) > 16384 {
				return nil, fmt.Errorf("座位表第 %d 条数据含有无效字段", index+1)
			}
			values[i] = csvSafe(value)
		}
		if err := writer.Write(values); err != nil {
			return nil, err
		}
		if output.Len() > MaxInputBytes {
			return nil, fmt.Errorf("座位表不能超过 %d MiB", MaxInputBytes>>20)
		}
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return nil, err
	}
	if output.Len() > MaxInputBytes {
		return nil, fmt.Errorf("座位表不能超过 %d MiB", MaxInputBytes>>20)
	}
	return output.Bytes(), nil
}

func csvSafe(value string) string {
	// Guard both direct formulas and control/space-prefixed formulas. CSV quoting alone does not do this.
	significant := strings.TrimLeftFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	})
	if value != "" && (strings.ContainsRune("\t\r\n", rune(value[0])) ||
		(significant != "" && strings.ContainsRune("=+-@＝＋－＠", firstRune(significant)))) {
		return "'" + value
	}
	return value
}

func firstRune(s string) rune {
	r, _ := utf8.DecodeRuneInString(s)
	return r
}
