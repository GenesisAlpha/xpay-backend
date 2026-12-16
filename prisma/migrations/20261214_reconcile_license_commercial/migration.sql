-- Migration: 20261214_reconcile_license_commercial
-- Reconciles LicenseScope and CommercialLicense into a single license engine.
-- CommercialLicense becomes the canonical superset (routes/methods/currencies/tier/grantType/priceCents).
-- LicenseScope, FeePolicy and PlatformBillingOrder link to CommercialLicense via foreign keys.
-- All changes are additive and backward-compatible.

-- ============================================================
-- 1. Extend commercial_licenses with LicenseScope superset fields
-- ============================================================
ALTER TABLE commercial_licenses
  ADD COLUMN IF NOT EXISTS routes TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS methods TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS currencies TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS tier TEXT NOT NULL DEFAULT 'starter',
  ADD COLUMN IF NOT EXISTS grant_type TEXT NOT NULL DEFAULT 'free' CHECK (grant_type IN ('free', 'paid', 'trial', 'admin')),
  ADD COLUMN IF NOT EXISTS price_cents DECIMAL(18, 2),
  ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'EUR',
  ADD COLUMN IF NOT EXISTS terms_version TEXT;

-- ============================================================
-- 2. Link license_scopes to commercial_licenses
-- ============================================================
ALTER TABLE license_scopes
  ADD COLUMN IF NOT EXISTS commercial_license_id UUID;

ALTER TABLE license_scopes
  ADD CONSTRAINT fk_license_scopes_commercial_license
  FOREIGN KEY (commercial_license_id) REFERENCES commercial_licenses(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_license_scopes_commercial_license ON license_scopes(commercial_license_id);

-- ============================================================
-- 3. Link fee_policies to commercial_licenses
-- ============================================================
ALTER TABLE fee_policies
  ADD COLUMN IF NOT EXISTS commercial_license_id UUID;

ALTER TABLE fee_policies
  ADD CONSTRAINT fk_fee_policies_commercial_license
  FOREIGN KEY (commercial_license_id) REFERENCES commercial_licenses(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_fee_policies_commercial_license ON fee_policies(commercial_license_id);

-- ============================================================
-- 4. Link platform_billing_orders to commercial_licenses
--    and add payment_confirmed_at (distinct from declared)
-- ============================================================
ALTER TABLE platform_billing_orders
  ADD COLUMN IF NOT EXISTS commercial_license_id UUID;

ALTER TABLE platform_billing_orders
  ADD CONSTRAINT fk_platform_billing_orders_commercial_license
  FOREIGN KEY (commercial_license_id) REFERENCES commercial_licenses(id) ON DELETE SET NULL;

ALTER TABLE platform_billing_orders
  ADD COLUMN IF NOT EXISTS payment_confirmed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_platform_billing_orders_commercial_license ON platform_billing_orders(commercial_license_id);
