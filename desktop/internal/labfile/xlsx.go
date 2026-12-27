package labfile

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"strconv"
	"strings"
)

const (
	maxZIPParts   = 512
	maxZIPContent = 64 << 20
	maxXMLPart    = 24 << 20
	maxMetadata   = 1 << 20
	maxExcelRow   = 1048576
)

type workbookArchive map[string]*zip.File

func openWorkbook(data []byte) (workbookArchive, error) {
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	if len(archive.File) > maxZIPParts {
		return nil, fmt.Errorf("工作簿包含过多文件")
	}
	files := make(workbookArchive, len(archive.File))
	var total uint64
	for _, file := range archive.File {
		name := strings.TrimSuffix(file.Name, "/")
		if name == "." || name == ".." || strings.HasPrefix(name, "../") || path.IsAbs(name) ||
			path.Clean(name) != name || strings.ContainsAny(name, "\\:\x00") {
			return nil, fmt.Errorf("工作簿文件路径无效")
		}
		if file.FileInfo().IsDir() {
			continue
		}
		if _, exists := files[name]; exists {
			return nil, fmt.Errorf("工作簿包含重名文件")
		}
		if file.UncompressedSize64 > maxZIPContent-total {
			return nil, fmt.Errorf("工作簿解压后体积过大")
		}
		total += file.UncompressedSize64
		files[name] = file
	}
	return files, nil
}

func (w workbookArchive) xml(name string, maxSize int64) (*xml.Decoder, error) {
	file := w[name]
	if file == nil || file.UncompressedSize64 > uint64(maxSize) {
		return nil, fmt.Errorf("缺少工作簿文件或其体积过大")
	}
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	// Enforce the actual decompression limit in addition to the ZIP directory sizes.
	data, err := io.ReadAll(io.LimitReader(reader, maxSize+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxSize {
		return nil, fmt.Errorf("工作簿文件解压后体积过大")
	}
	return xml.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")))), nil
}

type xlsxRelationship struct {
	ID     string `xml:"Id,attr"`
	Type   string `xml:"Type,attr"`
	Target string `xml:"Target,attr"`
	Mode   string `xml:"TargetMode,attr"`
}

func (w workbookArchive) relationships(name string) ([]xlsxRelationship, error) {
	decoder, err := w.xml(name, maxMetadata)
	if err != nil {
		return nil, err
	}
	var file struct {
		XMLName       xml.Name           `xml:"Relationships"`
		Relationships []xlsxRelationship `xml:"Relationship"`
	}
	if err := decoder.Decode(&file); err != nil {
		return nil, err
	}
	if len(file.Relationships) > maxZIPParts {
		return nil, fmt.Errorf("工作簿关联项过多")
	}
	seen := make(map[string]bool)
	for _, rel := range file.Relationships {
		if rel.ID == "" || seen[rel.ID] {
			return nil, fmt.Errorf("工作簿关联项缺少编号或编号重复")
		}
		seen[rel.ID] = true
		if strings.EqualFold(rel.Mode, "External") && !strings.HasSuffix(rel.Type, "/hyperlink") ||
			strings.HasSuffix(rel.Type, "/externalLink") {
			return nil, fmt.Errorf("不支持链接到外部工作簿或数据源，请将数据粘贴为值")
		}
	}
	return file.Relationships, nil
}

func (rel xlsxRelationship) localPath(base string) (string, error) {
	target := rel.Target
	if target == "" || rel.Mode != "" && !strings.EqualFold(rel.Mode, "Internal") ||
		strings.ContainsAny(target, "\\:?#\x00") || strings.HasPrefix(target, "//") {
		return "", fmt.Errorf("工作簿关联路径无效")
	}
	if strings.HasPrefix(target, "/") {
		target = path.Clean(strings.TrimPrefix(target, "/"))
	} else {
		target = path.Join(base, target)
	}
	if target == "." || target == ".." || strings.HasPrefix(target, "../") {
		return "", fmt.Errorf("工作簿关联路径无效")
	}
	return target, nil
}

type xlsxSheet struct {
	Name  string `xml:"name,attr"`
	ID    string `xml:"id,attr"`
	State string `xml:"state,attr"`
}

func excelSheetKind(name string) tableKind {
	switch normalizeHeader(name) {
	case "区域", "区域表", "机房区域", "areas", "rooms", "zones":
		return areaTable
	case "队伍", "队伍表", "参赛队伍", "队伍名单", "teams", "roster":
		return teamTable
	default:
		return auto
	}
}

func readXLSX(data []byte) ([]table, error) {
	archive, err := openWorkbook(data)
	if err != nil {
		return nil, err
	}
	root, err := archive.relationships("_rels/.rels")
	if err != nil {
		return nil, err
	}
	var bookPath string
	for _, rel := range root {
		if !strings.HasSuffix(rel.Type, "/officeDocument") {
			continue
		}
		if bookPath != "" {
			return nil, fmt.Errorf("工作簿主文件不唯一")
		}
		bookPath, err = rel.localPath("")
		if err != nil {
			return nil, err
		}
	}
	decoder, err := archive.xml(bookPath, maxMetadata)
	if err != nil {
		return nil, err
	}
	var book struct {
		XMLName xml.Name    `xml:"workbook"`
		Sheets  []xlsxSheet `xml:"sheets>sheet"`
	}
	if err := decoder.Decode(&book); err != nil {
		return nil, err
	}
	if len(book.Sheets) == 0 || len(book.Sheets) > maxZIPParts {
		return nil, fmt.Errorf("工作表数量无效")
	}
	relations, err := archive.relationships(path.Join(path.Dir(bookPath), "_rels", path.Base(bookPath)+".rels"))
	if err != nil {
		return nil, err
	}
	byID := make(map[string]xlsxRelationship)
	var shared []string
	var hasShared bool
	for _, rel := range relations {
		byID[rel.ID] = rel
		if strings.HasSuffix(rel.Type, "/sharedStrings") {
			if hasShared {
				return nil, fmt.Errorf("工作簿的共享文本文件不唯一")
			}
			hasShared = true
			sharedPath, err := rel.localPath(path.Dir(bookPath))
			if err != nil {
				return nil, err
			}
			shared, err = archive.sharedStrings(sharedPath)
			if err != nil {
				return nil, err
			}
		}
	}
	named, visible := make([]xlsxSheet, 0, 2), make([]xlsxSheet, 0, len(book.Sheets))
	seenKinds := make(map[tableKind]bool)
	for _, sheet := range book.Sheets {
		if sheet.State == "hidden" || sheet.State == "veryHidden" ||
			normalizeHeader(sheet.Name) == "填写示例" {
			continue
		}
		visible = append(visible, sheet)
		if kind := excelSheetKind(sheet.Name); kind != auto {
			if seenKinds[kind] {
				return nil, fmt.Errorf("有多个同类的区域或队伍工作表，请仅保留各一张")
			}
			seenKinds[kind] = true
			named = append(named, sheet)
		}
	}
	if len(named) == 0 && len(visible) == 1 {
		named = visible
	}
	if len(named) == 0 {
		return nil, fmt.Errorf("找不到「区域」或「队伍」工作表")
	}
	var results []table
	for _, sheet := range named {
		rel := byID[sheet.ID]
		if !strings.HasSuffix(rel.Type, "/worksheet") {
			return nil, fmt.Errorf("%s的类型无效", sheetLabel(sheet.Name))
		}
		sheetPath, err := rel.localPath(path.Dir(bookPath))
		if err != nil {
			return nil, err
		}
		sheetRels := path.Join(path.Dir(sheetPath), "_rels", path.Base(sheetPath)+".rels")
		if archive[sheetRels] != nil {
			if _, err := archive.relationships(sheetRels); err != nil {
				return nil, err
			}
		}
		rows, err := archive.sheetRows(sheetPath, shared)
		if err != nil {
			return nil, fmt.Errorf("%s：%w", sheetLabel(sheet.Name), err)
		}
		results = append(results, table{sheet: sheet.Name, kind: excelSheetKind(sheet.Name), rows: rows})
	}
	return results, nil
}

type xlsxText struct {
	Text string   `xml:"t"`
	Runs []string `xml:"r>t"`
}

func (t xlsxText) string() string {
	return t.Text + strings.Join(t.Runs, "")
}

func (w workbookArchive) sharedStrings(name string) ([]string, error) {
	decoder, err := w.xml(name, maxXMLPart)
	if err != nil {
		return nil, err
	}
	var values []string
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return values, nil
		}
		if err != nil {
			return nil, err
		}
		if element, ok := token.(xml.StartElement); ok && element.Name.Local == "si" {
			if len(values) == maxCells {
				return nil, fmt.Errorf("工作簿共享文本过多")
			}
			var item xlsxText
			if err := decoder.DecodeElement(&item, &element); err != nil {
				return nil, err
			}
			values = append(values, item.string())
		}
	}
}

type xlsxCell struct {
	Ref     string    `xml:"r,attr"`
	Type    string    `xml:"t,attr"`
	Value   string    `xml:"v"`
	Inline  xlsxText  `xml:"is"`
	Formula *struct{} `xml:"f"`
}

func (c xlsxCell) imported(shared []string) (cell, error) {
	if c.Formula != nil {
		return cell{formula: true}, nil
	}
	switch c.Type {
	case "inlineStr":
		return cell{value: strings.TrimSpace(c.Inline.string())}, nil
	case "s":
		index, err := strconv.Atoi(strings.TrimSpace(c.Value))
		if err != nil || index < 0 || index >= len(shared) {
			return cell{}, fmt.Errorf("共享文本引用无效")
		}
		return cell{value: strings.TrimSpace(shared[index])}, nil
	case "", "n":
		return cell{value: strings.TrimSpace(c.Value), numeric: true}, nil
	default:
		return cell{value: strings.TrimSpace(c.Value)}, nil
	}
}

func (w workbookArchive) sheetRows(name string, shared []string) ([]record, error) {
	decoder, err := w.xml(name, maxXMLPart)
	if err != nil {
		return nil, err
	}
	var rows []record
	var inData bool
	var previous, cells, textBytes int
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return rows, nil
		}
		if err != nil {
			return nil, err
		}
		switch element := token.(type) {
		case xml.StartElement:
			if element.Name.Local == "sheetData" {
				inData = true
			}
			if !inData || element.Name.Local != "row" {
				continue
			}
			number := previous + 1
			for _, attr := range element.Attr {
				if attr.Name.Local == "r" {
					number, _ = strconv.Atoi(attr.Value)
					break
				}
			}
			if number <= previous || number > maxExcelRow {
				return nil, fmt.Errorf("工作表行号无效")
			}
			previous = number
			row, err := xlsxRow(decoder, number, &cells, &textBytes, shared)
			if err != nil {
				return nil, fmt.Errorf("第 %d 行：%w", number, err)
			}
			if len(row) > 0 {
				if len(rows) > maxRows {
					return nil, fmt.Errorf("工作表不能超过 %d 条数据", maxRows)
				}
				rows = append(rows, record{number: number, cells: row})
			}
		case xml.EndElement:
			if element.Name.Local == "sheetData" {
				inData = false
			}
		}
	}
}

func xlsxRow(decoder *xml.Decoder, rowNumber int, cellCount, textBytes *int, shared []string) ([]cell, error) {
	var row []cell
	previous := 0
	for {
		token, err := decoder.Token()
		if err != nil {
			return nil, err
		}
		switch element := token.(type) {
		case xml.StartElement:
			if element.Name.Local != "c" {
				if err := decoder.Skip(); err != nil {
					return nil, err
				}
				continue
			}
			*cellCount += 1
			if *cellCount > maxCells {
				return nil, fmt.Errorf("工作表单元格过多")
			}
			var entry xlsxCell
			if err := decoder.DecodeElement(&entry, &element); err != nil {
				return nil, err
			}
			column := previous + 1
			if entry.Ref != "" {
				column = xlsxColumn(entry.Ref, rowNumber)
			}
			if column <= previous {
				return nil, fmt.Errorf("工作表单元格地址无效")
			}
			previous = column
			value, err := entry.imported(shared)
			if err != nil {
				return nil, err
			}
			if value.value == "" && !value.formula {
				continue
			}
			*textBytes += len(value.value)
			if *textBytes > MaxInputBytes {
				return nil, fmt.Errorf("工作表解析后的文本体积过大")
			}
			if column > maxColumns {
				return nil, fmt.Errorf("工作表列数过多")
			}
			if len(row) < column {
				row = append(row, make([]cell, column-len(row))...)
			}
			row[column-1] = value
		case xml.EndElement:
			return row, nil
		}
	}
}

func xlsxColumn(ref string, rowNumber int) int {
	column, index := 0, 0
	for index < len(ref) && ref[index] >= 'A' && ref[index] <= 'Z' {
		column = column*26 + int(ref[index]-'A') + 1
		index++
		if index > 3 {
			return 0
		}
	}
	number, err := strconv.Atoi(ref[index:])
	if err != nil || number != rowNumber || column > 16384 {
		return 0
	}
	return column
}
