-- CreateTable
CREATE TABLE "places" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_ref" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "local_name" TEXT,
    "category" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lon" DOUBLE PRECISION NOT NULL,
    "address" TEXT NOT NULL,
    "raw" JSONB NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "places_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_cache" (
    "key" CHAR(64) NOT NULL,
    "provider" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "api_cache_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "provider_slots" (
    "provider" TEXT NOT NULL,
    "next_slot" TIMESTAMPTZ(3) NOT NULL,
    "day" DATE NOT NULL,
    "used_today" INTEGER NOT NULL DEFAULT 0,
    "blocked_at" TIMESTAMPTZ(3),
    "blocked_reason" TEXT,

    CONSTRAINT "provider_slots_pkey" PRIMARY KEY ("provider")
);

-- CreateIndex
CREATE UNIQUE INDEX "places_provider_provider_ref_key" ON "places"("provider", "provider_ref");

-- CreateIndex
CREATE INDEX "api_cache_expires_at_idx" ON "api_cache"("expires_at");

-- Custom CHECK constraints, added by hand (Prisma does not model them; see the first migration).
ALTER TABLE "places" ADD CONSTRAINT "places_lat_range" CHECK ("lat" BETWEEN -90 AND 90);
ALTER TABLE "places" ADD CONSTRAINT "places_lon_range" CHECK ("lon" BETWEEN -180 AND 180);
ALTER TABLE "places" ADD CONSTRAINT "places_name_present" CHECK (btrim("name") <> '');
ALTER TABLE "api_cache" ADD CONSTRAINT "api_cache_key_hex" CHECK ("key" ~ '^[0-9a-f]{64}$');
ALTER TABLE "api_cache" ADD CONSTRAINT "api_cache_expires_after_fetch" CHECK ("expires_at" > "fetched_at");
ALTER TABLE "provider_slots" ADD CONSTRAINT "provider_slots_used_non_negative" CHECK ("used_today" >= 0);
-- A block always says why, so the human who clears it knows what happened.
ALTER TABLE "provider_slots" ADD CONSTRAINT "provider_slots_block_has_reason" CHECK (("blocked_at" IS NULL) = ("blocked_reason" IS NULL));
