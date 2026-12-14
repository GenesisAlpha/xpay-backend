-- Migration: 20261214_exec001_control_plane_commercial_risk_comms
-- Adds XPAY control plane, commercial billing, risk holds and merchant communications tables.
-- All changes are additive and backward-compatible. No existing columns are modified or dropped.

-- ============================================================
-- 1. Provider accounts (control plane)
-- ============================================================
CREATE TABLE IF NOT EXISTS provider_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alias TEXT NOT NULL UNIQUE,
    provider TEXT NOT NULL DEFAULT 'stripe',
    legal_owner TEXT NOT NULL,
    geography TEXT NOT NULL,
    environment TEXT NOT NULL DEFAULT 'test' CHECK (environment IN ('test', 'live')),
    credential_ref TEXT NOT NULL,
    capabilities JSONB NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'revoked')),
    connection_tested_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_accounts_provider ON provider_accounts(provider);
CREATE INDEX IF NOT EXISTS idx_provider_accounts_status ON provider_accounts(status);
CREATE INDEX IF NOT EXISTS idx_provider_accounts_environment ON provider_accounts(environment);

-- ============================================================
-- 2. Provider connections (merchant/store <-> provider account)
-- ============================================================
CREATE TABLE IF NOT EXISTS provider_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'observe' CHECK (mode IN ('observe', 'execute', 'observe_execute')),
    credential_ref TEXT NOT NULL,
    verified BOOLEAN NOT NULL DEFAULT false,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_connections_merchant ON provider_connections(merchant_id);
CREATE INDEX IF NOT EXISTS idx_provider_connections_store ON provider_connections(store_id);
CREATE INDEX IF NOT EXISTS idx_provider_connections_account ON provider_connections(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_provider_connections_mode ON provider_connections(mode);
CREATE UNIQUE INDEX IF NOT EXISTS ux_provider_connections_unique ON provider_connections(merchant_id, store_id, provider_account_id, mode);

-- ============================================================
-- 3. Webhook endpoints (provider webhook provisioning)
-- ============================================================
CREATE TABLE IF NOT EXISTS webhook_endpoints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    provider_endpoint_id TEXT NOT NULL,
    url TEXT NOT NULL,
    signing_secret_ref TEXT NOT NULL,
    events TEXT[] NOT NULL DEFAULT '{}',
    environment TEXT NOT NULL DEFAULT 'test' CHECK (environment IN ('test', 'live')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'failed', 'revoked')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_account ON webhook_endpoints(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_provider_id ON webhook_endpoints(provider_endpoint_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_webhook_endpoints_provider_id ON webhook_endpoints(provider_endpoint_id);

-- ============================================================
-- 4. Payment method capabilities
-- ============================================================
CREATE TABLE IF NOT EXISTS payment_method_capabilities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    method TEXT NOT NULL,
    currencies TEXT[] NOT NULL DEFAULT '{}',
    countries TEXT[] NOT NULL DEFAULT '{}',
    min_amount DECIMAL(18, 2),
    max_amount DECIMAL(18, 2),
    contractual_restrictions JSONB NOT NULL DEFAULT '{}',
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_method_capabilities_account ON payment_method_capabilities(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_payment_method_capabilities_method ON payment_method_capabilities(method);

-- ============================================================
-- 5. Routes (logical commercial processing paths)
-- ============================================================
CREATE TABLE IF NOT EXISTS routes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alias TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'suspended', 'archived')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_routes_status ON routes(status);

-- ============================================================
-- 6. Route versions (immutable routing policy)
-- ============================================================
CREATE TABLE IF NOT EXISTS route_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    version INT NOT NULL,
    eligible_accounts JSONB NOT NULL DEFAULT '[]',
    priority INT NOT NULL DEFAULT 0,
    weight INT NOT NULL DEFAULT 0,
    thresholds JSONB NOT NULL DEFAULT '{}',
    methods TEXT[] NOT NULL DEFAULT '{}',
    currencies TEXT[] NOT NULL DEFAULT '{}',
    settlement_constraints JSONB NOT NULL DEFAULT '{}',
    risk_constraints JSONB NOT NULL DEFAULT '{}',
    is_default BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_route_versions_route_version ON route_versions(route_id, version);
CREATE INDEX IF NOT EXISTS idx_route_versions_route ON route_versions(route_id);
CREATE INDEX IF NOT EXISTS idx_route_versions_default ON route_versions(is_default) WHERE is_default;

-- ============================================================
-- 7. Route targets (eligible accounts per route version)
-- ============================================================
CREATE TABLE IF NOT EXISTS route_targets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    route_version_id UUID NOT NULL REFERENCES route_versions(id) ON DELETE CASCADE,
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    priority INT NOT NULL DEFAULT 0,
    weight INT NOT NULL DEFAULT 0,
    volume_limit_cents DECIMAL(18, 2),
    volume_used_cents DECIMAL(18, 2) NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'EUR',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_route_targets_version ON route_targets(route_version_id);
CREATE INDEX IF NOT EXISTS idx_route_targets_account ON route_targets(provider_account_id);

-- ============================================================
-- 8. Route grants (merchant/store assignment to routes)
-- ============================================================
CREATE TABLE IF NOT EXISTS route_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    route_id UUID NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    merchant_id UUID REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    tier TEXT,
    license_scope_id UUID,
    valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    valid_until TIMESTAMPTZ,
    precedence INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_route_grants_route ON route_grants(route_id);
CREATE INDEX IF NOT EXISTS idx_route_grants_merchant ON route_grants(merchant_id);
CREATE INDEX IF NOT EXISTS idx_route_grants_store ON route_grants(store_id);
CREATE INDEX IF NOT EXISTS idx_route_grants_tier ON route_grants(tier);

-- ============================================================
-- 9. License scopes (commercial entitlements)
-- ============================================================
CREATE TABLE IF NOT EXISTS license_scopes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    routes TEXT[] NOT NULL DEFAULT '{}',
    methods TEXT[] NOT NULL DEFAULT '{}',
    currencies TEXT[] NOT NULL DEFAULT '{}',
    tier TEXT NOT NULL DEFAULT 'starter',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked', 'expired')),
    valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    valid_until TIMESTAMPTZ,
    grant_type TEXT NOT NULL DEFAULT 'free' CHECK (grant_type IN ('free', 'paid', 'trial', 'admin')),
    price_cents DECIMAL(18, 2),
    currency TEXT DEFAULT 'EUR',
    terms_version TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_license_scopes_merchant ON license_scopes(merchant_id);
CREATE INDEX IF NOT EXISTS idx_license_scopes_store ON license_scopes(store_id);
CREATE INDEX IF NOT EXISTS idx_license_scopes_status ON license_scopes(status);

-- ============================================================
-- 10. Fee policies (versioned commercial fee rules)
-- ============================================================
CREATE TABLE IF NOT EXISTS fee_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    route_id UUID REFERENCES routes(id) ON DELETE SET NULL,
    method TEXT,
    currency TEXT,
    flow TEXT NOT NULL DEFAULT 'transaction',
    percent_bps INT NOT NULL DEFAULT 0,
    fixed_minor_amount INT NOT NULL DEFAULT 0,
    min_fee_minor_amount INT,
    max_fee_minor_amount INT,
    volume_tiers JSONB NOT NULL DEFAULT '{}',
    country TEXT,
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_until TIMESTAMPTZ,
    fee_payer TEXT NOT NULL DEFAULT 'merchant' CHECK (fee_payer IN ('merchant', 'payer', 'platform')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fee_policies_merchant ON fee_policies(merchant_id);
CREATE INDEX IF NOT EXISTS idx_fee_policies_store ON fee_policies(store_id);
CREATE INDEX IF NOT EXISTS idx_fee_policies_route ON fee_policies(route_id);
CREATE INDEX IF NOT EXISTS idx_fee_policies_effective FROM fee_policies(effective_from, effective_until);

-- ============================================================
-- 11. Payment attempts (immutable selected route/account/fee)
-- ============================================================
CREATE TABLE IF NOT EXISTS payment_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    route_id UUID REFERENCES routes(id) ON DELETE SET NULL,
    route_version_id UUID REFERENCES route_versions(id) ON DELETE SET NULL,
    provider_account_id UUID REFERENCES provider_accounts(id) ON DELETE SET NULL,
    amount DECIMAL(18, 2) NOT NULL,
    currency TEXT NOT NULL,
    fee_policy_id UUID REFERENCES fee_policies(id) ON DELETE SET NULL,
    fee_amount DECIMAL(18, 2) NOT NULL DEFAULT 0,
    net_amount DECIMAL(18, 2) NOT NULL DEFAULT 0,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'reconciliation', 'refunded')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_transaction ON payment_attempts(transaction_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_merchant ON payment_attempts(merchant_id);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_idempotency ON payment_attempts(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_status ON payment_attempts(status);

-- ============================================================
-- 12. Platform billing rails (XPAY own revenue collection)
-- ============================================================
CREATE TABLE IF NOT EXISTS platform_billing_rails (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rail TEXT NOT NULL UNIQUE CHECK (rail IN ('pix_brl', 'eur_iban', 'usdt')),
    beneficiary_ref TEXT NOT NULL,
    config_json JSONB NOT NULL DEFAULT '{}',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- 13. Platform billing orders (license/commercial orders)
-- ============================================================
CREATE TABLE IF NOT EXISTS platform_billing_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    rail_id UUID REFERENCES platform_billing_rails(id) ON DELETE SET NULL,
    order_reference TEXT NOT NULL UNIQUE,
    amount DECIMAL(18, 2) NOT NULL,
    currency TEXT NOT NULL,
    entitlement_snapshot JSONB NOT NULL DEFAULT '{}',
    idempotency_key TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL DEFAULT 'created' CHECK (state IN ('created', 'awaiting_payment', 'payment_declared', 'under_review', 'payment_verified', 'active', 'provisioning_failed', 'expired', 'cancelled', 'rejected', 'reconciliation_required', 'refund_review')),
    quote_expiry TIMESTAMPTZ,
    payment_declared_at TIMESTAMPTZ,
    payment_verified_at TIMESTAMPTZ,
    approved_by UUID REFERENCES merchants(id),
    approved_at TIMESTAMPTZ,
    evidence_ref TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_billing_orders_merchant ON platform_billing_orders(merchant_id);
CREATE INDEX IF NOT EXISTS idx_platform_billing_orders_reference ON platform_billing_orders(order_reference);
CREATE INDEX IF NOT EXISTS idx_platform_billing_orders_state ON platform_billing_orders(state);
CREATE INDEX IF NOT EXISTS idx_platform_billing_orders_idempotency ON platform_billing_orders(idempotency_key);

-- ============================================================
-- 14. Notification outbox (durable notifications)
-- ============================================================
CREATE TABLE IF NOT EXISTS notification_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel TEXT NOT NULL DEFAULT 'telegram',
    recipient_ref TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}',
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'dead_letter')),
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 5,
    next_retry_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sent_at TIMESTAMPTZ,
    error TEXT
);

CREATE INDEX IF NOT EXISTS idx_notification_outbox_status ON notification_outbox(status);
CREATE INDEX IF NOT EXISTS idx_notification_outbox_next_retry ON notification_outbox(next_retry_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_notification_outbox_idempotency ON notification_outbox(idempotency_key);

-- ============================================================
-- 15. Risk cases (case-based suspension/reserve/hold)
-- ============================================================
CREATE TABLE IF NOT EXISTS risk_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
    case_type TEXT NOT NULL CHECK (case_type IN ('suspension', 'reserve', 'hold', 'review')),
    amount DECIMAL(18, 2),
    currency TEXT,
    reason TEXT NOT NULL,
    evidence JSONB NOT NULL DEFAULT '{}',
    expiry TIMESTAMPTZ,
    review_due TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'released', 'escalated')),
    approved_by UUID REFERENCES merchants(id),
    approved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_risk_cases_merchant ON risk_cases(merchant_id);
CREATE INDEX IF NOT EXISTS idx_risk_cases_store ON risk_cases(store_id);
CREATE INDEX IF NOT EXISTS idx_risk_cases_status ON risk_cases(status);
CREATE INDEX IF NOT EXISTS idx_risk_cases_type ON risk_cases(case_type);

-- ============================================================
-- 16. Risk holds (reserved/held funds)
-- ============================================================
CREATE TABLE IF NOT EXISTS risk_holds (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    risk_case_id UUID NOT NULL REFERENCES risk_cases(id) ON DELETE CASCADE,
    wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    amount DECIMAL(18, 2) NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'forfeited')),
    released_at TIMESTAMPTZ,
    released_by UUID REFERENCES merchants(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_risk_holds_case ON risk_holds(risk_case_id);
CREATE INDEX IF NOT EXISTS idx_risk_holds_wallet ON risk_holds(wallet_id);
CREATE INDEX IF NOT EXISTS idx_risk_holds_status ON risk_holds(status);

-- ============================================================
-- 17. Merchant communications (scheduled merchant notices)
-- ============================================================
CREATE TABLE IF NOT EXISTS merchant_communications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'notice' CHECK (type IN ('popup', 'banner', 'notification', 'contextual')),
    severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
    cta_label TEXT,
    cta_url TEXT,
    placement TEXT NOT NULL DEFAULT 'dashboard',
    start_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    end_at TIMESTAMPTZ,
    timezone TEXT NOT NULL DEFAULT 'UTC',
    priority INT NOT NULL DEFAULT 0,
    audience JSONB NOT NULL DEFAULT '{}',
    exclusions JSONB NOT NULL DEFAULT '{}',
    frequency TEXT NOT NULL DEFAULT 'once' CHECK (frequency IN ('once', 'per_session', 'every_login', 'acknowledgment_required')),
    dismissible BOOLEAN NOT NULL DEFAULT true,
    version INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'active', 'expired', 'paused', 'archived')),
    created_by UUID REFERENCES merchants(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_merchant_communications_status ON merchant_communications(status);
CREATE INDEX IF NOT EXISTS idx_merchant_communications_schedule ON merchant_communications(start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_merchant_communications_type ON merchant_communications(type);

-- ============================================================
-- 18. Observer requests (admin-managed observer provisioning)
-- ============================================================
CREATE TABLE IF NOT EXISTS observer_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    store_id UUID REFERENCES stores(id) ON DELETE SET NULL,
    requested_by UUID NOT NULL REFERENCES merchants(id),
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'review', 'provisioning', 'verified', 'active', 'suspended', 'failed', 'revoked')),
    reason TEXT,
    mode TEXT NOT NULL DEFAULT 'observer',
    stripe_account_id TEXT,
    webhook_secret_ref TEXT,
    observer_merchant_email TEXT,
    store_code TEXT,
    reviewed_by UUID REFERENCES merchants(id),
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_observer_requests_merchant ON observer_requests(merchant_id);
CREATE INDEX IF NOT EXISTS idx_observer_requests_store ON observer_requests(store_id);
CREATE INDEX IF NOT EXISTS idx_observer_requests_status ON observer_requests(status);

-- ============================================================
-- 19. Provider event inbox (durable inbound event storage)
-- ============================================================
CREATE TABLE IF NOT EXISTS provider_event_inbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}',
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed BOOLEAN NOT NULL DEFAULT false,
    processing_status TEXT NOT NULL DEFAULT 'pending' CHECK (processing_status IN ('pending', 'processed', 'failed', 'reconciliation')),
    dedupe_key TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_event_inbox_account ON provider_event_inbox(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_provider_event_inbox_event_id ON provider_event_inbox(event_id);
CREATE INDEX IF NOT EXISTS idx_provider_event_inbox_dedupe ON provider_event_inbox(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_provider_event_inbox_processing ON provider_event_inbox(processing_status);

-- ============================================================
-- 20. Observations (external observation records)
-- ============================================================
CREATE TABLE IF NOT EXISTS observations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    provider_account_id UUID REFERENCES provider_accounts(id) ON DELETE SET NULL,
    external_reference TEXT NOT NULL,
    event_type TEXT NOT NULL,
    amount DECIMAL(18, 2),
    currency TEXT,
    metadata JSONB NOT NULL DEFAULT '{}',
    ownership_proven BOOLEAN NOT NULL DEFAULT false,
    provenance TEXT NOT NULL DEFAULT 'external',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_observations_store ON observations(store_id);
CREATE INDEX IF NOT EXISTS idx_observations_external_ref ON observations(external_reference);
CREATE INDEX IF NOT EXISTS idx_observations_provider ON observations(provider_account_id);

-- ============================================================
-- 21. Reconciliation cases (ambiguous event resolution)
-- ============================================================
CREATE TABLE IF NOT EXISTS reconciliation_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_account_id UUID NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    event_inbox_id UUID REFERENCES provider_event_inbox(id) ON DELETE SET NULL,
    observation_id UUID REFERENCES observations(id) ON DELETE SET NULL,
    case_type TEXT NOT NULL DEFAULT 'unmatched' CHECK (case_type IN ('unmatched', 'duplicate', 'conflict', 'uncertain')),
    amount DECIMAL(18, 2),
    currency TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'escalated')),
    resolution TEXT,
    resolved_by UUID REFERENCES merchants(id),
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_cases_account ON reconciliation_cases(provider_account_id);
CREATE INDEX IF NOT EXISTS idx_reconciliation_cases_status ON reconciliation_cases(status);