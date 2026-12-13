ALTER TABLE "transactions" ADD COLUMN "checkout_session_id" UUID;
CREATE UNIQUE INDEX "transactions_checkout_session_id_key" ON "transactions"("checkout_session_id");
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_checkout_session_id_fkey"
    FOREIGN KEY ("checkout_session_id") REFERENCES "checkout_sessions"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
