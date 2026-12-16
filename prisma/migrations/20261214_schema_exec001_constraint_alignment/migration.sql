-- Migration: 20261214_schema_exec001_constraint_alignment
-- Aligns CHECK constraints on commercial_audit_events and merchant_communications
-- with EXEC-001 runtime values ('RISK_HOLD_RELEASED', 'RISK_CASE_RESOLVED', and 'notice'),
-- and ensures stores.processing_mode and stores.observer_config exist for fresh deployments.
-- All statements are idempotent for both clean-install and upgrade paths.

-- ============================================================
-- 1. Align commercial_audit_events action constraint
-- ============================================================
ALTER TABLE commercial_audit_events
  DROP CONSTRAINT IF EXISTS commercial_audit_events_action_check;

ALTER TABLE commercial_audit_events
  ADD CONSTRAINT commercial_audit_events_action_check
  CHECK (action IN (
    'PLAN_PUBLISHED',
    'LICENSE_GRANTED',
    'LICENSE_STATUS_CHANGED',
    'RISK_HOLD_RELEASED',
    'RISK_CASE_RESOLVED'
  ));

-- ============================================================
-- 2. Align merchant_communications type constraint (matches DEFAULT 'notice')
-- ============================================================
ALTER TABLE merchant_communications
  DROP CONSTRAINT IF EXISTS merchant_communications_type_check;

ALTER TABLE merchant_communications
  ADD CONSTRAINT merchant_communications_type_check
  CHECK (type IN ('popup', 'banner', 'notification', 'contextual', 'notice'));

-- ============================================================
-- 3. Ensure stores observer/processing mode columns exist (matches schema.prisma & prod)
-- ============================================================
ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS processing_mode TEXT NOT NULL DEFAULT 'ORCHESTRATED',
  ADD COLUMN IF NOT EXISTS observer_config JSONB;
