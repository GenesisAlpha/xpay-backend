-- Recover runtime-only Store columns applied via db push on production (2026-12-09)
ALTER TABLE "stores"
  ADD COLUMN IF NOT EXISTS "processing_mode" TEXT NOT NULL DEFAULT 'ORCHESTRATED',
  ADD COLUMN IF NOT EXISTS "observer_config" JSONB;