ALTER TABLE "checkout_sessions"
  ADD COLUMN "api_environment" TEXT CHECK ("api_environment" IN ('test', 'live')),
  ADD COLUMN "idempotency_hash" TEXT;

-- Nullable for legacy checkout and payment-link sessions.
CREATE UNIQUE INDEX "checkout_idempotency_store_environment_key"
  ON "checkout_sessions"("store_id", "api_environment", "idempotency_hash");
