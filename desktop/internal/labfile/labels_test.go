package labfile

import (
	"bytes"
	"html/template"
	"strings"
	"testing"
)

func TestLabelTextMatchesHTMLTemplate(t *testing.T) {
	const sample = `赛场 "C++" & 'A' </title><script>1</script> 😀`
	plan := DeskLabels{Title: sample, English: sample, SiteName: sample, Version: 12, Rows: []SeatRow{
		{Area: "A", Seat: "A-01", Name: sample, English: sample, School: sample},
		{Area: "B2", Seat: "B2-14"},
	}}
	out, err := ExportLabels(plan)
	if err != nil {
		t.Fatal(err)
	}
	var expected bytes.Buffer
	if err := template.Must(template.New("sample").Parse(`{{.}}`)).Execute(&expected, sample); err != nil {
		t.Fatal(err)
	}
	// Once in the title, three shared fields per article, and three on A1.
	if bytes.Count(out, expected.Bytes()) != 10 || bytes.Contains(out, []byte("<script>")) || !bytes.Contains(out, []byte(">B2-14</b>")) {
		t.Fatal("unexpected text escaping or mixed-area label")
	}
	for _, bad := range []string{"\x00", "\n", "\r", string([]byte{0xff}), strings.Repeat("席", 257)} {
		for _, field := range []*string{&plan.Title, &plan.English, &plan.SiteName, &plan.Rows[0].Name, &plan.Rows[0].English, &plan.Rows[0].School} {
			*field = bad
			if data, err := ExportLabels(plan); err == nil || data != nil {
				t.Fatal("invalid input leaked partial labels")
			}
			*field = sample
		}
	}
}

func TestLargeLabelExportLimit(t *testing.T) {
	plan := venueLabels(maxRows)
	plan.Title = strings.Repeat("+", 256)
	plan.SiteName = plan.Title
	if out, err := ExportLabels(plan); err == nil || out != nil {
		t.Fatal("oversized export returned data")
	}
}
