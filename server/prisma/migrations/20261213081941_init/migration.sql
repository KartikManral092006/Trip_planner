-- CreateEnum
CREATE TYPE "member_role" AS ENUM ('owner', 'editor', 'viewer');

-- CreateEnum
CREATE TYPE "pace" AS ENUM ('relaxed', 'normal', 'packed');

-- CreateEnum
CREATE TYPE "trip_status" AS ENUM ('draft', 'planning', 'finalized');

-- CreateEnum
CREATE TYPE "budget_category" AS ENUM ('stay', 'food', 'local_transport', 'other');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trips" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "destination_name" TEXT NOT NULL,
    "destination_ref" TEXT NOT NULL,
    "dest_lat" DOUBLE PRECISION NOT NULL,
    "dest_lon" DOUBLE PRECISION NOT NULL,
    "dest_bbox_south" DOUBLE PRECISION NOT NULL,
    "dest_bbox_west" DOUBLE PRECISION NOT NULL,
    "dest_bbox_north" DOUBLE PRECISION NOT NULL,
    "dest_bbox_east" DOUBLE PRECISION NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "status" "trip_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_members" (
    "trip_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "member_role" NOT NULL,
    "budget_per_person" DECIMAL(12,2),
    "interests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pace" "pace" NOT NULL DEFAULT 'normal',
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_members_pkey" PRIMARY KEY ("trip_id","user_id")
);

-- CreateTable
CREATE TABLE "invites" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "role" "member_role" NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "max_uses" INTEGER NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_budgets" (
    "trip_id" UUID NOT NULL,
    "category" "budget_category" NOT NULL,
    "amount_per_person_per_day" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "category_budgets_pkey" PRIMARY KEY ("trip_id","category")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "trips_owner_id_idx" ON "trips"("owner_id");

-- CreateIndex
CREATE INDEX "trip_members_user_id_idx" ON "trip_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites"("token_hash");

-- CreateIndex
CREATE INDEX "invites_trip_id_idx" ON "invites"("trip_id");

-- AddForeignKey
ALTER TABLE "trips" ADD CONSTRAINT "trips_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Custom CHECK constraints, added by hand. Prisma does not model CHECK constraints, so it
-- neither creates them nor removes them. They are a last line of defence: the services
-- validate the same rules first and return friendly errors.
ALTER TABLE "users" ADD CONSTRAINT "users_email_normalised" CHECK ("email" = lower(btrim("email")));
ALTER TABLE "trips" ADD CONSTRAINT "trips_dates_ordered" CHECK ("end_date" >= "start_date");
ALTER TABLE "trips" ADD CONSTRAINT "trips_currency_code" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_budget_non_negative" CHECK ("budget_per_person" >= 0);
-- Prisma maps String[] to a nullable column; NOT NULL here would be undone by the next migration.
ALTER TABLE "trip_members" ADD CONSTRAINT "trip_members_interests_present" CHECK ("interests" IS NOT NULL);
ALTER TABLE "invites" ADD CONSTRAINT "invites_max_uses_positive" CHECK ("max_uses" >= 1);
ALTER TABLE "invites" ADD CONSTRAINT "invites_uses_within_limit" CHECK ("uses" >= 0 AND "uses" <= "max_uses");
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_amount_non_negative" CHECK ("amount_per_person_per_day" >= 0);
