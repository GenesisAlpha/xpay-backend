-- Link a reviewed service request to XPAY's own billing order; never to a merchant payment.
ALTER TABLE marketplace_requests
 ADD COLUMN billing_order_id UUID UNIQUE REFERENCES platform_billing_orders(id),
 ADD COLUMN payment_instructions JSONB,
 ADD COLUMN payment_reference TEXT,
 ADD COLUMN receipt_key TEXT UNIQUE,
 ADD COLUMN fulfilled_at TIMESTAMPTZ;
