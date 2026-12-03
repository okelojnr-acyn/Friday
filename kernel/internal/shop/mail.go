package shop

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Sender is the kernel's mailer.
type Sender interface {
	Send(to, subject, body string) error
}

// Mail emails a shopper when their order is placed, paid, ready or
// cancelled (event inventory.shop_order.updated, delivered locally).
type Mail struct {
	Pool   *pgxpool.Pool
	Mailer Sender

	// "placed" emails per address this hour: anyone can place an order,
	// so a stranger's address mustn't be flooded with them.
	mu     sync.Mutex
	window time.Time
	counts map[string]int
}

const placedPerHour = 3

// allowPlaced, like Handlers.allowN, counts per fixed window.
// shortcut: per-process window, move to a table if the kernel runs twice.
func (m *Mail) allowPlaced(to string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if now := time.Now(); now.Sub(m.window) >= time.Hour || m.counts == nil {
		m.window, m.counts = now, map[string]int{}
	}
	to = strings.ToLower(strings.TrimSpace(to))
	m.counts[to]++
	return m.counts[to] <= placedPerHour
}

func money(cents int64, currency string) string {
	return fmt.Sprintf("%s %d.%02d", currency, cents/100, cents%100)
}

// Deliver is a gateway.Deliverer Local subscriber. A failed send returns
// the error, so the event is retried.
func (m *Mail) Deliver(ctx context.Context, eventID, orgID, typ string, payload []byte) error {
	var o struct {
		Number     string `json:"number"`
		Status     string `json:"status"`
		Email      string `json:"email"`
		Fulfilment string `json:"fulfilment"`
		TotalCents int64  `json:"total_cents"`
	}
	if err := json.Unmarshal(payload, &o); err != nil || o.Email == "" || m.Mailer == nil {
		return nil // nothing to send; never retry a bad payload
	}
	var shop, currency string
	if err := m.Pool.QueryRow(ctx, `SELECT name, currency FROM core.orgs WHERE id::text = $1`, orgID).Scan(&shop, &currency); err != nil {
		return err
	}
	total := money(o.TotalCents, currency)
	var subject, line string
	if o.Fulfilment == "donation" {
		// Only the thanks: the giver pays at once, nothing is made ready.
		if o.Status != "paid" {
			return nil
		}
		body := fmt.Sprintf("Hello,\n\nThank you for your donation of %s. This email is your receipt (%s).\n\n%s", total, o.Number, shop)
		return m.Mailer.Send(o.Email, "Thank you for your donation · "+shop, body)
	}
	switch o.Status {
	case "placed":
		if !m.allowPlaced(o.Email) {
			return nil // over the cap: dropped, never retried
		}
		// Sent before any payment: it must never read like a confirmation.
		subject, line = "Order "+o.Number+" received, not paid yet", "Thanks for your order of "+total+". It isn't paid yet: you'll get another email once your payment is confirmed."
	case "paid":
		subject, line = "Order "+o.Number+" is paid", "We've received "+total+" and are getting your order ready."
	case "ready":
		subject = "Order " + o.Number + " is ready"
		line = "Your order is ready to collect."
		if o.Fulfilment == "delivery" {
			line = "Your order is on its way to you."
		}
	case "cancelled":
		subject, line = "Order "+o.Number+" is cancelled", "Your order has been cancelled. If you paid, the money is coming back to you."
	default:
		return nil
	}
	body := fmt.Sprintf("Hello,\n\n%s\n\nOrder %s, %s.\n\n%s", line, o.Number, total, shop)
	return m.Mailer.Send(o.Email, subject+" · "+shop, body)
}
