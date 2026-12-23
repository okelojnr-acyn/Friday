// Package mail sends the one kind of email the kernel ever needs to
// send: a passwordless-login OTP code. Deliberately plain SMTP (net/smtp,
// stdlib only) rather than a vendor SDK -- it works against any SMTP
// relay (a real provider's SMTP endpoint, Mailtrap/Mailpit for staging, a
// self-hosted Postfix), so adopting Friday never means adopting a
// specific email vendor at the auth layer.
package mail

import (
	"fmt"
	"log"
	"net/mail"
	"net/smtp"
	"os"
	"strings"
)

type Mailer struct {
	host, port, user, pass, from string
}

func New() *Mailer {
	return &Mailer{
		host: os.Getenv("SMTP_HOST"),
		port: envOr("SMTP_PORT", "587"),
		user: os.Getenv("SMTP_USER"),
		pass: os.Getenv("SMTP_PASS"),
		from: envOr("SMTP_FROM", "Friday <no-reply@localhost>"),
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// Send delivers a plain-text email. If SMTP_HOST was never set it logs
// that nothing was sent, and with FRIDAY_DEV=1 (local dev, infra
// docker-compose) prints the whole email, so the OTP code shows up in
// the kernel's own log with zero mail-server setup. Without FRIDAY_DEV
// the body stays out of the log: on a real server, sign-in codes in
// the kernel log would let anyone who can read it sign in.
func (m *Mailer) Send(to, subject, body string) error {
	// ".invalid" never delivers (RFC 2606): till-only cashiers have such an
	// address (auth.TillOnlyDomain). Sending would only bounce.
	if strings.HasSuffix(strings.ToLower(strings.TrimSpace(to)), ".invalid") {
		return nil
	}
	if m.host == "" {
		if os.Getenv("FRIDAY_DEV") == "1" {
			log.Printf("[mail:dev] to=%s subject=%q\n%s", to, subject, body)
		} else {
			log.Printf("[mail:dev] not sent to %s (SMTP_HOST unset)", to)
		}
		return nil
	}
	msg := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\n\r\n%s\r\n", m.from, to, subject, body)
	addr := m.host + ":" + m.port
	var auth smtp.Auth
	if m.user != "" {
		auth = smtp.PlainAuth("", m.user, m.pass, m.host)
	}
	// The SMTP envelope sender (RFC 5321 MAIL FROM) must be a bare
	// address -- unlike the message's own "From:" header (RFC 5322),
	// it can't carry a "Display Name <addr>" wrapper. Passing m.from
	// (which does have one, e.g. "Friday <no-reply@...>") straight
	// through here makes the relay reject the command with no error
	// surfaced anywhere the caller could see, since Register's handler
	// intentionally doesn't fail signup over a mail error.
	envelopeFrom := m.from
	if parsed, err := mail.ParseAddress(m.from); err == nil {
		envelopeFrom = parsed.Address
	}
	return smtp.SendMail(addr, auth, envelopeFrom, []string{to}, []byte(msg))
}
