package org

import (
	"testing"
	"time"
)

// Guss's buttons follow apps, roles and jobs: it is told, never polls.
func TestAppsChangingTellsGuss(t *testing.T) {
	got := make(chan string, 1)
	OnAccessChange = func(org string) { got <- org }
	defer func() { OnAccessChange = nil }()
	(&AppsOn{}).Forget("org-1")
	select {
	case org := <-got:
		if org != "org-1" {
			t.Fatalf("told about %q", org)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Guss was never told the apps changed")
	}
	OnAccessChange = nil
	AccessChanged("org-2") // unset: nothing happens, nothing blocks
}
