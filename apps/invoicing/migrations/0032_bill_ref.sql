-- A till sale that pays a bill Hospitality keeps open (a restaurant table
-- or a hotel stay): "hospitality:order:<id>" or "hospitality:booking:<id>".
-- Kept on the sale so a payment confirmed later (an M-Pesa prompt, a card)
-- still closes the bill (invoicing.bill.paid).
ALTER TABLE invoices ADD COLUMN bill_ref TEXT NOT NULL DEFAULT '';
