-- The waiter took a ready dish to the table: the floor stops showing it as
-- waiting to be served.
ALTER TABLE order_lines ADD COLUMN served_at TIMESTAMPTZ;
