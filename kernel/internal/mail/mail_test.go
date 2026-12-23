package mail

import (
	"bytes"
	"log"
	"os"
	"strings"
	"testing"
)

func logOf(t *testing.T, dev string) string {
	t.Helper()
	t.Setenv("SMTP_HOST", "")
	t.Setenv("FRIDAY_DEV", dev)
	var buf bytes.Buffer
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	if err := New().Send("a@x.test", "Your Friday login code", "Your code is 123456"); err != nil {
		t.Fatal(err)
	}
	return buf.String()
}

// Without SMTP and outside dev, a sign-in code must never reach the log.
func TestNoSMTPLogsNoBodyOutsideDev(t *testing.T) {
	out := logOf(t, "")
	if strings.Contains(out, "123456") || !strings.Contains(out, "not sent to a@x.test (SMTP_HOST unset)") {
		t.Fatalf("log: %q", out)
	}
}

func TestNoSMTPPrintsBodyInDev(t *testing.T) {
	if out := logOf(t, "1"); !strings.Contains(out, "123456") {
		t.Fatalf("log: %q", out)
	}
}

func TestNeverMailsInvalidDomains(t *testing.T) {
	// A host that can't be reached: Send must return before dialling it.
	m := &Mailer{host: "127.0.0.1", port: "1", from: "Friday <no-reply@x.test>"}
	if err := m.Send("pos-ab12@cashier.invalid", "Code", "123456"); err != nil {
		t.Fatalf("tried to mail a .invalid address: %v", err)
	}
}
