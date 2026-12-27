// Package labfile reads local roster spreadsheets and writes public seating CSVs.
package labfile

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

const (
	MaxInputBytes = 12 << 20
	maxRows       = 5000
	maxColumns    = 256
	maxCells      = 250000
	maxIssues     = 10000
	maxSafeInt    = 1<<53 - 1
)

// Source identifies the original one-based worksheet row or text line.
type Source struct {
	Sheet string `json:"sheet"`
	Row   int    `json:"row"`
}

type Area struct {
	Code     string   `json:"code"`
	Name     string   `json:"name"`
	Start    int64    `json:"start"`
	Count    int64    `json:"count"`
	Reserved []string `json:"reserved"`
	Disabled []string `json:"disabled"`
	Source
}

type Team struct {
	Name     string   `json:"name"`
	English  string   `json:"english"`
	School   string   `json:"school"`
	Username string   `json:"username"`
	Account  string   `json:"account"`
	Rank     string   `json:"rank"`
	Area     string   `json:"area"`
	Seat     string   `json:"seat"`
	Members  []string `json:"members"`
	Coach    string   `json:"coach"`
	Source
}

type Issue struct {
	Source
	Field      string `json:"field"`
	Code       string `json:"code"`
	Severity   string `json:"severity"`
	Message    string `json:"message"`
	RelatedRow int    `json:"relatedRow,omitempty"`
}

// Result contains editable import rows and their validation issues.
type Result struct {
	Areas  []Area  `json:"areas"`
	Teams  []Team  `json:"teams"`
	Issues []Issue `json:"issues"`
}

type tableKind int

const (
	auto tableKind = iota
	areaTable
	teamTable
)

type cell struct {
	value   string
	formula bool
	numeric bool
}

type record struct {
	number int
	cells  []cell
}

type table struct {
	sheet string
	kind  tableKind
	rows  []record
}

// Parse reads XLSX, UTF-8 CSV or TSV. Use an empty name or a .txt name for clipboard text.
// File/format errors stop parsing. Row issues are returned with the preview.
func Parse(name string, data []byte) (Result, error) {
	result := Result{Areas: []Area{}, Teams: []Team{}, Issues: []Issue{}}
	tables, err := readTables(name, data)
	if err != nil {
		return result, err
	}
	for _, input := range tables {
		if err := result.addTable(input); err != nil {
			return result, err
		}
	}
	result.checkConflicts()
	return result, nil
}

func readTables(name string, data []byte) ([]table, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("导入内容为空")
	}
	if len(data) > MaxInputBytes {
		return nil, fmt.Errorf("导入文件不能超过 %d MiB", MaxInputBytes>>20)
	}

	var tables []table
	switch strings.ToLower(filepath.Ext(name)) {
	case ".xlsx":
		workbook, err := readXLSX(data)
		if err != nil {
			return nil, fmt.Errorf("无法读取 Excel 工作簿：%w", err)
		}
		tables = workbook
	case "", ".txt", ".csv", ".tsv":
		delimited, err := readDelimited(name, data)
		if err != nil {
			return nil, err
		}
		tables = []table{delimited}
	default:
		return nil, fmt.Errorf("请选择 .xlsx、.csv 或 .tsv 文件")
	}
	return tables, nil
}

func normalizeHeader(header string) string {
	normalized := strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || strings.ContainsRune("_-()（）", r) || r == '\uFEFF' {
			return -1
		}
		return unicode.ToLower(r)
	}, header)
	for _, suffix := range []string{"必填", "选填", "可选", "required", "optional"} {
		normalized = strings.TrimSuffix(normalized, suffix)
	}
	return normalized
}

var areaFields = map[string][]string{
	"code":     {"区域编号", "区域代码", "区号", "机房编号", "区域", "area", "area code", "area id", "code", "room code", "zone code"},
	"name":     {"区域名称", "机房名称", "区域名", "名称", "area name", "room name", "zone name", "name", "location"},
	"start":    {"起始序号", "起始座位序号", "起始编号", "起始号", "start", "start number", "starting number", "first seat"},
	"count":    {"座位数量", "座位数", "容量", "机位数", "count", "capacity", "seats", "seat count"},
	"reserved": {"备用座位号", "备用座位", "备用席", "reserved", "reserved seats", "spare seats"},
	"disabled": {"停用座位号", "停用座位", "禁用座位", "disabled", "disabled seats", "unavailable seats"},
}

var teamFields = map[string][]string{
	"name":     {"中文队名", "队名", "队伍名称", "中文名", "队名中文", "name", "team", "team name", "team name zh", "chinese team name", "chinese name"},
	"english":  {"英文队名", "英文名", "队名英文", "english", "english name", "english team name", "team name en"},
	"school":   {"学校", "学校名称", "高校", "院校", "单位", "school", "university", "institution", "organization", "organisation"},
	"username": {"参赛账号", "参赛帐号", "账号", "帐号", "登录账号", "用户名", "username", "user", "login", "account name", "contest account"},
	"account":  {"账号处理", "帐号处理", "账号操作", "account", "account action", "account mode", "account operation", "account handling"},
	"rank":     {"参赛资格", "资格", "正式或打星", "正式/打星", "参赛类型", "rank", "eligibility", "participation", "team status"},
	"area":     {"区域编号", "区域代码", "区域", "区号", "机房编号", "area", "area code", "area id", "room", "room code", "zone", "zone code"},
	"seat":     {"指定座位号", "完整座位号", "座位号", "座位", "机位号", "机位", "seat", "seat id", "seat number", "assigned seat", "desk"},
	"members":  {"队员", "队员名单", "选手", "成员", "members", "team members", "contestants", "participants"},
	"member1":  {"队员一", "队员1", "选手一", "选手1", "成员一", "成员1", "member 1", "contestant 1", "participant 1"},
	"member2":  {"队员二", "队员2", "选手二", "选手2", "成员二", "成员2", "member 2", "contestant 2", "participant 2"},
	"member3":  {"队员三", "队员3", "选手三", "选手3", "成员三", "成员3", "member 3", "contestant 3", "participant 3"},
	"coach":    {"教练", "教练姓名", "指导老师", "领队", "coach", "coach name", "advisor"},
}

func aliases(fields map[string][]string) map[string]string {
	result := make(map[string]string)
	for field, names := range fields {
		for _, name := range names {
			result[normalizeHeader(name)] = field
		}
	}
	return result
}

var areaHeaders, teamHeaders = aliases(areaFields), aliases(teamFields)

func inferKind(header []cell) tableKind {
	var explicitArea, explicitTeam, hasAreaCode, hasAreaName, hasTeamName bool
	for _, value := range header {
		key := normalizeHeader(value.value)
		switch areaHeaders[key] {
		case "code":
			hasAreaCode = true
		case "name":
			hasAreaName = true
			explicitArea = explicitArea || key != "name" && key != "名称"
		case "start", "count", "reserved", "disabled":
			explicitArea = true
		}
		switch teamHeaders[key] {
		case "name":
			hasTeamName = true
			explicitTeam = explicitTeam || key != "name"
		case "english", "school", "username", "account", "rank", "seat", "members", "member1", "member2", "member3", "coach":
			explicitTeam = true
		}
	}
	if explicitArea && !explicitTeam || hasAreaCode && hasAreaName && !explicitTeam {
		return areaTable
	}
	if explicitTeam && !explicitArea || hasTeamName && !explicitArea {
		return teamTable
	}
	return auto
}

func (r *Result) issue(source Source, field, code, severity, message string, relatedRow int) {
	if len(r.Issues) == maxIssues {
		r.Issues = append(r.Issues, Issue{Source: source, Code: "issue_limit", Severity: "error", Message: "问题过多，请分批修正后重新导入"})
		return
	}
	if len(r.Issues) > maxIssues {
		return
	}
	r.Issues = append(r.Issues, Issue{Source: source, Field: field, Code: code, Severity: severity, Message: message, RelatedRow: relatedRow})
}

func (r *Result) addTable(input table) error {
	if len(input.rows) == 0 {
		return fmt.Errorf("%s缺少表头", sheetLabel(input.sheet))
	}
	header := input.rows[0]
	kind := input.kind
	if kind == auto {
		kind = inferKind(header.cells)
	}
	if kind == auto {
		return fmt.Errorf("%s无法识别表头，请使用区域或队伍模板", sheetLabel(input.sheet))
	}

	fields := teamHeaders
	if kind == areaTable {
		fields = areaHeaders
	}
	columns := make([]string, len(header.cells))
	seenFields := make(map[string]bool)
	headerSource := Source{Sheet: input.sheet, Row: header.number}
	for index, c := range header.cells {
		field := fields[normalizeHeader(c.value)]
		if c.formula {
			r.issue(headerSource, "", "formula", "error", "表头不能使用 Excel 公式", 0)
		}
		if field == "" {
			continue
		}
		if seenFields[field] {
			r.issue(headerSource, field, "duplicate_column", "error", "同一字段匹配到多个表头，请保留一列", 0)
			continue
		}
		seenFields[field] = true
		columns[index] = field
	}
	if len(seenFields) == 0 {
		return fmt.Errorf("%s没有可识别的列", sheetLabel(input.sheet))
	}
	for _, row := range input.rows[1:] {
		source := Source{Sheet: input.sheet, Row: row.number}
		values := make(map[string]string, len(seenFields))
		hasData := false
		for index, field := range columns {
			if field == "" || index >= len(row.cells) {
				continue
			}
			c := row.cells[index]
			if c.formula {
				r.issue(source, field, "formula", "error", "此单元格是 Excel 公式，请粘贴为值后重新导入", 0)
				hasData = true
				continue
			}
			value := strings.TrimSpace(c.value)
			if value == "" {
				continue
			}
			hasData = true
			if len(value) > 16384 || strings.ContainsRune(value, 0) {
				r.issue(source, field, "invalid_text", "error", "单元格内容过长或含有无法导入的字符", 0)
				continue
			}
			if c.numeric && (field == "username" || field == "code" || field == "area") {
				r.issue(source, field, "numeric_identifier", "warning", "此编号在 Excel 中存为数字，如有前导零，请把该列设为文本并核对原值", 0)
			}
			values[field] = value
		}
		if !hasData {
			continue
		}
		if kind == areaTable {
			r.Areas = append(r.Areas, r.readArea(source, values))
		} else {
			r.Teams = append(r.Teams, r.readTeam(source, values))
		}
	}
	if len(r.Areas) > maxRows || len(r.Teams) > maxRows {
		return fmt.Errorf("每场最多导入 %d 个区域和 %d 支队伍", maxRows, maxRows)
	}
	return nil
}

func sheetLabel(sheet string) string {
	if sheet == "" {
		return "表格"
	}
	return "工作表「" + sheet + "」"
}

func splitList(value string) []string {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		return strings.ContainsRune(",，;；、\r\n", r)
	})
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		if item := strings.TrimSpace(part); item != "" {
			result = append(result, item)
		}
	}
	return result
}

var (
	areaRE    = regexp.MustCompile(`^[A-Za-z0-9]{1,64}$`)
	seatRE    = regexp.MustCompile(`^[A-Za-z0-9]{1,64}-(0[1-9]|[1-9][0-9]{1,15})$`)
	integerRE = regexp.MustCompile(`^[0-9]+$`)
)

func upperCode(value string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' {
			return r - ('a' - 'A')
		}
		return r
	}, value)
}

func positiveInt(value string) int64 {
	number, err := strconv.ParseInt(value, 10, 64)
	if err != nil || number < 1 || number > maxSafeInt || !integerRE.MatchString(value) {
		return 0
	}
	return number
}

func validSeat(seat string) bool {
	_, sequence, _ := strings.Cut(seat, "-")
	return seatRE.MatchString(seat) && positiveInt(sequence) != 0
}

func (r *Result) readArea(source Source, values map[string]string) Area {
	area := Area{
		Code: upperCode(values["code"]), Name: values["name"], Start: 1,
		Count: positiveInt(values["count"]), Reserved: splitList(upperCode(values["reserved"])),
		Disabled: splitList(upperCode(values["disabled"])), Source: source,
	}
	if !areaRE.MatchString(area.Code) {
		r.issue(source, "code", "invalid_area", "error", "区域编号须为 1 至 64 位英文字母或数字", 0)
	}
	if area.Name == "" {
		r.issue(source, "name", "required", "error", "请填写区域名称", 0)
	}
	if text := values["start"]; text != "" {
		area.Start = positiveInt(text)
		if area.Start == 0 {
			r.issue(source, "start", "invalid_number", "error", "起始序号须为正整数", 0)
		}
	}
	if area.Count == 0 || area.Count > maxRows || area.Start+area.Count-1 > maxSafeInt {
		r.issue(source, "count", "invalid_number", "error", "座位数须在 1 至 5000 之间且生成的序号有效", 0)
	}
	seenSeats := make(map[string]bool)
	for _, list := range []struct {
		field string
		seats []string
	}{{"reserved", area.Reserved}, {"disabled", area.Disabled}} {
		for _, seat := range list.seats {
			if !validSeat(seat) || !area.containsSeat(seat) {
				r.issue(source, list.field, "invalid_seat", "error", fmt.Sprintf("座位 %s 不在该区域的范围内，请填写完整编号", seat), 0)
			}
			if seenSeats[seat] {
				r.issue(source, list.field, "duplicate_seat", "error", fmt.Sprintf("备用或停用座位 %s 重复", seat), 0)
			}
			seenSeats[seat] = true
		}
	}
	return area
}

func (a Area) containsSeat(seat string) bool {
	prefix, sequence, _ := strings.Cut(seat, "-")
	number := positiveInt(sequence)
	return prefix == a.Code && a.Start > 0 && number >= a.Start && number-a.Start < a.Count
}

func (r *Result) readTeam(source Source, values map[string]string) Team {
	team := Team{
		Name: values["name"], English: values["english"], School: values["school"], Username: values["username"],
		Account: values["account"], Rank: values["rank"], Area: upperCode(values["area"]), Seat: upperCode(values["seat"]),
		Members: splitList(values["members"]), Coach: values["coach"], Source: source,
	}
	for _, field := range []string{"member1", "member2", "member3"} {
		if name := values[field]; name != "" {
			team.Members = append(team.Members, name)
		}
	}
	if team.Name == "" && team.English == "" && team.Username == "" {
		r.issue(source, "name", "required", "error", "请填写队名或参赛账号", 0)
	}
	if team.Area != "" && !areaRE.MatchString(team.Area) {
		r.issue(source, "area", "invalid_area", "error", "区域编号须为 1 至 64 位英文字母或数字", 0)
	}
	if team.Seat != "" {
		prefix, _, _ := strings.Cut(team.Seat, "-")
		if !validSeat(team.Seat) {
			r.issue(source, "seat", "invalid_seat", "error", "请填写完整座位号，例如 A-01", 0)
		} else if team.Area != "" && team.Area != prefix {
			r.issue(source, "seat", "area_mismatch", "error", "指定座位号的前缀与区域编号不符", 0)
		}
	}
	return team
}

func (r *Result) checkConflicts() {
	areas := make(map[string]Area)
	unavailable := make(map[string]bool)
	totalSeats := int64(0)
	for _, area := range r.Areas {
		if area.Count <= maxRows {
			totalSeats += area.Count
			if totalSeats > maxRows && totalSeats-area.Count <= maxRows {
				r.issue(area.Source, "count", "seat_limit", "error", "单场最多维护 5000 个座位", 0)
			}
		}
		if area.Code == "" {
			continue
		}
		if first, exists := areas[area.Code]; exists {
			r.issue(area.Source, "code", "duplicate_area", "error", fmt.Sprintf("区域编号 %s 与第 %d 行重复", area.Code, first.Row), first.Row)
			continue
		}
		areas[area.Code] = area
		for _, seat := range area.Reserved {
			unavailable[seat] = true
		}
		for _, seat := range area.Disabled {
			unavailable[seat] = true
		}
	}
	usernames, seats, names := make(map[string]int), make(map[string]int), make(map[string]int)
	for _, team := range r.Teams {
		r.checkDuplicate(team.Source, "username", "参赛账号", strings.ToLower(team.Username), usernames, "error")
		r.checkDuplicate(team.Source, "seat", "座位号", team.Seat, seats, "error")
		r.checkDuplicate(team.Source, "name", "中文队名", strings.ToLower(team.Name), names, "warning")
		code := team.Area
		if code == "" && validSeat(team.Seat) {
			code, _, _ = strings.Cut(team.Seat, "-")
		}
		if area, exists := areas[code]; exists && validSeat(team.Seat) {
			if !area.containsSeat(team.Seat) {
				r.issue(team.Source, "seat", "seat_outside_area", "error", "指定座位号不在导入区域的座位范围内", 0)
			} else if unavailable[team.Seat] {
				r.issue(team.Source, "seat", "unavailable_seat", "error", "指定座位已标记为备用或停用", 0)
			}
		} else if code != "" && len(areas) > 0 && !exists {
			r.issue(team.Source, "area", "unknown_area", "warning", fmt.Sprintf("待核对区域 %s 是否已在本场建立", code), 0)
		}
	}
}

func (r *Result) checkDuplicate(source Source, field, label, value string, seen map[string]int, severity string) {
	if value == "" {
		return
	}
	if first, exists := seen[value]; exists {
		r.issue(source, field, "duplicate_"+field, severity, fmt.Sprintf("%s与第 %d 行重复", label, first), first)
		return
	}
	seen[value] = source.Row
}
