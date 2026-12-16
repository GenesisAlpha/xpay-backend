CREATE TABLE "payment_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "currency" TEXT NOT NULL,
    "amount_minor" BIGINT,
    "min_amount_minor" BIGINT,
    "max_amount_minor" BIGINT,
    "external_reference" TEXT,
    "max_uses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "expires_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_links_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "payment_links_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "payment_links_kind_check" CHECK (
        ("kind" = 'fixed') OR
        ("kind" = 'dynamic' AND "max_uses" IS NOT NULL AND "max_uses" = 1 AND "expires_at" IS NOT NULL AND "amount_minor" IS NOT NULL)
    ),
    CONSTRAINT "payment_links_amount_check" CHECK (
        ("amount_minor" IS NOT NULL AND "amount_minor" BETWEEN 50 AND 9007199254740991
         AND "min_amount_minor" IS NULL AND "max_amount_minor" IS NULL) OR
        ("amount_minor" IS NULL AND "min_amount_minor" IS NOT NULL AND "max_amount_minor" IS NOT NULL
         AND "min_amount_minor" BETWEEN 50 AND 9007199254740991
         AND "max_amount_minor" BETWEEN "min_amount_minor" AND 9007199254740991)
    ),
    CONSTRAINT "payment_links_uses_check" CHECK (
        "uses" >= 0 AND ("max_uses" IS NULL OR "max_uses" > 0 AND "uses" <= "max_uses")
    )
);

CREATE UNIQUE INDEX "payment_links_code_key" ON "payment_links"("code");
CREATE INDEX "payment_links_merchant_id_created_at_idx" ON "payment_links"("merchant_id", "created_at");
CREATE INDEX "payment_links_store_id_idx" ON "payment_links"("store_id");

ALTER TABLE "checkout_sessions" ADD COLUMN "payment_link_id" UUID, ADD COLUMN "payment_link_request_key" TEXT;
ALTER TABLE "checkout_sessions" ADD CONSTRAINT "checkout_sessions_payment_link_id_fkey"
    FOREIGN KEY ("payment_link_id") REFERENCES "payment_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "checkout_sessions_payment_link_id_payment_link_request_key_key"
    ON "checkout_sessions"("payment_link_id", "payment_link_request_key");
