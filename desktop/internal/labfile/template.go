package labfile

import _ "embed"

// The example worksheet is for reference only and is excluded by Parse.
//
//go:embed roster-template.xlsx
var rosterTemplate string

func RosterTemplate() []byte { return []byte(rosterTemplate) }
