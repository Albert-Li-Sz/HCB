package main

import (
	"context"
	"testing"
)

func TestRejectUnknownCommandsAndIncompleteFlags(t *testing.T) {
	for _, args := range [][]string{
		{"shell", "whoami"}, {"seat-network", "--url", "external.invalid"}, {"first-boot", "/tmp/plan"},
		{"seal", "--target", "/target"}, {"seal", "--target", "/target", "--confirm", "yes"},
		{"configure", "--server", "https://example.invalid"}, {"configure", "--server", "file:///", "--tid", "bad", "--site-id", "main"},
		{"stage", "--check", "--target", "/target", "--plan", "/tmp/plan", "--package", "/tmp/pkg"},
		{"stage", "--plan", "/tmp/plan", "--package", "/tmp/pkg"}, {"stage", "--target", "/target"},
	} {
		if err := execute(context.Background(), args); err == nil {
			t.Errorf("accepted %q", args)
		}
	}
}
