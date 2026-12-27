package labfile

import (
	"bytes"
	"encoding/binary"
	"encoding/csv"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

func delimitedText(data []byte) (string, error) {
	if len(data) >= 2 {
		var order binary.ByteOrder
		switch {
		case data[0] == 0xff && data[1] == 0xfe:
			order = binary.LittleEndian
		case data[0] == 0xfe && data[1] == 0xff:
			order = binary.BigEndian
		}
		if order != nil {
			data = data[2:]
			if len(data)%2 != 0 {
				return "", fmt.Errorf("UTF-16 表格文件不完整")
			}
			encoded := make([]uint16, len(data)/2)
			for index := range encoded {
				encoded[index] = order.Uint16(data[index*2:])
			}
			return string(utf16.Decode(encoded)), nil
		}
	}
	data = bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	if !utf8.Valid(data) {
		return "", fmt.Errorf("无法读取表格编码，请用 UTF-8 CSV 或 Unicode TSV 另存")
	}
	return string(data), nil
}

func readDelimited(name string, data []byte) (table, error) {
	input := table{}
	content, err := delimitedText(data)
	if err != nil {
		return input, err
	}
	if len(content) > MaxInputBytes || strings.ContainsRune(content, 0) {
		return input, fmt.Errorf("表格文本过长或含有空字符")
	}
	// Excel's delimited formats can have CRLF or lone CR line breaks.
	if !strings.ContainsRune(content, '\n') {
		content = strings.ReplaceAll(content, "\r", "\n")
	}

	delimiters := []rune{'\t', ',', ';'}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".csv":
		delimiters = []rune{',', ';', '\t'}
	case ".tsv":
		delimiters = []rune{'\t'}
	}
	var reader *csv.Reader
	var header []cell
	var rowNumber, matches int
	for _, delimiter := range delimiters {
		if strings.Count(content, string(delimiter)) > maxCells*2 {
			continue
		}
		candidate := csv.NewReader(strings.NewReader(content))
		candidate.Comma = delimiter
		candidate.FieldsPerRecord = -1
		row, number, err := nextDelimited(candidate)
		if err != nil {
			continue
		}
		kind := inferKind(row)
		if kind == auto {
			// Retain an unrecognized multi-column header for explicit mapping.
			// Any positive field match still takes precedence over this guess.
			if matches == 0 && len(row) > 1 && len(row) > len(header) {
				reader, header, rowNumber = candidate, row, number
			}
			continue
		}
		lookup := teamHeaders
		if kind == areaTable {
			lookup = areaHeaders
		}
		hits := 0
		for _, value := range row {
			if lookup[normalizeHeader(value.value)] != "" {
				hits++
			}
		}
		if hits > matches {
			reader, header, rowNumber, matches = candidate, row, number, hits
			input.kind = kind
		}
	}
	if reader == nil {
		return input, fmt.Errorf("无法识别表头，请使用带表头的 CSV 或 TSV，或从 Excel 复制表头及数据")
	}

	input.rows = []record{{number: rowNumber, cells: header}}
	cellCount := len(header)
	for {
		row, number, err := nextDelimited(reader)
		if err == io.EOF {
			return input, nil
		}
		if err != nil {
			return input, fmt.Errorf("文本表格第 %d 行格式无效。请核对分隔符和引号", number)
		}
		if len(input.rows) > maxRows {
			return input, fmt.Errorf("表格不能超过 %d 条数据", maxRows)
		}
		cellCount += len(row)
		if cellCount > maxCells {
			return input, fmt.Errorf("文本表格单元格过多")
		}
		if len(row) > len(header) {
			for _, extra := range row[len(header):] {
				if strings.TrimSpace(extra.value) != "" {
					return input, fmt.Errorf("文本表格第 %d 行的列数超过表头，请核对分隔符和引号", number)
				}
			}
		}
		input.rows = append(input.rows, record{number: number, cells: row})
	}
}

func nextDelimited(reader *csv.Reader) ([]cell, int, error) {
	for {
		row, err := reader.Read()
		if parseErr, ok := err.(*csv.ParseError); ok {
			return nil, parseErr.Line, err
		}
		if err != nil {
			return nil, 0, err
		}
		number, _ := reader.FieldPos(0)
		if len(row) > maxColumns {
			return nil, number, fmt.Errorf("表格列数过多")
		}
		cells := make([]cell, len(row))
		hasData := false
		for index, item := range row {
			trimmed := strings.TrimSpace(item)
			cells[index] = cell{value: trimmed}
			hasData = hasData || trimmed != ""
		}
		if hasData {
			return cells, number, nil
		}
	}
}
