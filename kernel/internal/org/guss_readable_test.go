package org

import (
	"slices"
	"testing"
)

// Guss is offered only the apps it may read itself.
func TestGussReadable(t *testing.T) {
	on := []string{"invoicing", "inventory", "hospitality", "properties"}
	got := GussReadable(on, map[string]string{"inventory": "write", "invoicing": "read", "properties": "none"})
	if !slices.Equal(got, []string{"invoicing", "inventory"}) {
		t.Fatalf("readable: %v", got)
	}
	if got := GussReadable(on, nil); len(got) != 0 {
		t.Fatalf("no access, nothing: %v", got)
	}
}
