package desk

import (
	"encoding/json"
	"testing"
)

func TestRenderQueueSnapshot(t *testing.T) {
	for _, event := range []string{
		`{"status":"idle","queue":0,"queueMore":false,"failed":1,"backoff":2}`,
		`{"status":"rendering","queue":7,"queueMore":true,"failed":0,"backoff":0}`,
		`{"status":"idle","queue":3}`,
	} {
		var status renderState
		if err := json.Unmarshal([]byte(event), &status); err != nil {
			t.Fatal(err)
		}
		r := renderer{state: status}
		raw, err := json.Marshal(r.snapshot())
		if err != nil {
			t.Fatal(err)
		}
		var want, got map[string]any
		if json.Unmarshal([]byte(event), &want) != nil || json.Unmarshal(raw, &got) != nil {
			t.Fatal("invalid renderer event")
		}
		for key, value := range want {
			if got[key] != value {
				t.Errorf("%s changed %s in %s", event, key, raw)
			}
		}
		if _, paged := want["queueMore"]; !paged && got["queueMore"] != nil {
			t.Errorf("legacy queue misidentified as a batch in %s", raw)
		}
	}
}
