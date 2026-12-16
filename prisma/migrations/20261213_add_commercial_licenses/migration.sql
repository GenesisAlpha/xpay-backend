CREATE TABLE commercial_plan_versions (
  code TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  name TEXT NOT NULL,
  billing_kind TEXT NOT NULL CHECK (billing_kind IN (
    'FREE', 'TRIAL', 'ONE_TIME', 'PERPETUAL', 'MONTHLY', 'ANNUAL', 'USAGE_BASED'
  )),
  feature_codes JSONB NOT NULL CHECK (jsonb_typeof(feature_codes) = 'array'),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (code, version),
  CHECK ((code = 'FREE') = (billing_kind = 'FREE'))
);

INSERT INTO commercial_plan_versions (code, version, name, billing_kind, feature_codes)
VALUES ('FREE', 1, 'XPAY Free', 'FREE', '["platform.explore", "demo.payment-intelligence"]'::jsonb);

CREATE UNIQUE INDEX commercial_stores_owner ON stores (id, merchant_id);

CREATE TABLE commercial_licenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES merchants (id),
  store_id UUID,
  plan_code TEXT NOT NULL CHECK (plan_code <> 'FREE'),
  plan_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'REVOKED')),
  valid_from TIMESTAMPTZ NOT NULL,
  valid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (store_id, merchant_id) REFERENCES stores (id, merchant_id),
  FOREIGN KEY (plan_code, plan_version) REFERENCES commercial_plan_versions (code, version),
  CHECK (valid_until IS NULL OR valid_until > valid_from)
);

CREATE INDEX commercial_licenses_by_merchant
  ON commercial_licenses (merchant_id, store_id, status, valid_from);

CREATE TABLE commercial_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('PLAN_PUBLISHED', 'LICENSE_GRANTED', 'LICENSE_STATUS_CHANGED')),
  target_id TEXT NOT NULL,
  details JSONB NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE FUNCTION commercial_reject_history_edit() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Commercial history is append-only';
END;
$$;

CREATE TRIGGER commercial_plan_history_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON commercial_plan_versions
  FOR EACH STATEMENT EXECUTE FUNCTION commercial_reject_history_edit();

CREATE TRIGGER commercial_audit_history_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON commercial_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION commercial_reject_history_edit();
