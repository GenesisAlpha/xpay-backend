CREATE TABLE "observed_payment_fixtures" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "store_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual_demo_csv',
    "status" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "observed_payment_fixtures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "observed_payment_fixtures_store_id_fkey"
        FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "observed_payment_fixtures_demo_check" CHECK (
        "source" = 'manual_demo_csv' AND "provider" IN ('demo_card', 'demo_bank')
        AND "external_id" ~ '^DEMO-[A-Z0-9][A-Z0-9_-]{0,58}$'
        AND "status" IN ('pending', 'succeeded', 'failed', 'refunded')
        AND "currency" IN ('EUR', 'USD', 'GBP', 'BRL', 'JPY')
        AND "amount_minor" > 0
    )
);

CREATE UNIQUE INDEX "observed_payment_fixtures_store_id_provider_external_id_key"
    ON "observed_payment_fixtures"("store_id", "provider", "external_id");
CREATE INDEX "observed_payment_fixtures_store_id_occurred_at_id_idx"
    ON "observed_payment_fixtures"("store_id", "occurred_at", "id");
