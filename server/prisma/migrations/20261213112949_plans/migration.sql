-- CreateEnum
CREATE TYPE "plan_status" AS ENUM ('draft', 'proposed', 'accepted', 'superseded');

-- CreateEnum
CREATE TYPE "travel_profile" AS ENUM ('driving', 'walking');

-- CreateEnum
CREATE TYPE "cost_source" AS ENUM ('user');

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "status" "plan_status" NOT NULL DEFAULT 'draft',
    "validation" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_items" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "day_no" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "place_id" UUID NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,
    "outdoor" BOOLEAN NOT NULL,
    "est_cost_per_person" DECIMAL(12,2),
    "cost_source" "cost_source",
    "notes" TEXT,

    CONSTRAINT "plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plan_legs" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "from_item_id" UUID NOT NULL,
    "to_item_id" UUID NOT NULL,
    "profile" "travel_profile" NOT NULL,
    "duration_s" INTEGER NOT NULL,
    "distance_m" INTEGER NOT NULL,
    "estimated" BOOLEAN NOT NULL,

    CONSTRAINT "plan_legs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plans_trip_id_version_no_key" ON "plans"("trip_id", "version_no");

-- CreateIndex
CREATE INDEX "plan_items_place_id_idx" ON "plan_items"("place_id");

-- CreateIndex
CREATE UNIQUE INDEX "plan_items_plan_id_day_no_position_key" ON "plan_items"("plan_id", "day_no", "position");

-- CreateIndex
CREATE UNIQUE INDEX "plan_legs_from_item_id_key" ON "plan_legs"("from_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "plan_legs_to_item_id_key" ON "plan_legs"("to_item_id");

-- CreateIndex
CREATE INDEX "plan_legs_plan_id_idx" ON "plan_legs"("plan_id");

-- AddForeignKey
ALTER TABLE "plans" ADD CONSTRAINT "plans_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_place_id_fkey" FOREIGN KEY ("place_id") REFERENCES "places"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_from_item_id_fkey" FOREIGN KEY ("from_item_id") REFERENCES "plan_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_to_item_id_fkey" FOREIGN KEY ("to_item_id") REFERENCES "plan_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Custom rules, added by hand (Prisma does not model CHECK constraints or partial indexes).
-- At most one accepted plan per trip: accepting a new one must supersede the old one first.
CREATE UNIQUE INDEX "plans_one_accepted_per_trip" ON "plans"("trip_id") WHERE "status" = 'accepted';
ALTER TABLE "plans" ADD CONSTRAINT "plans_version_positive" CHECK ("version_no" > 0);
ALTER TABLE "plans" ADD CONSTRAINT "plans_validation_object" CHECK (jsonb_typeof("validation") = 'object');
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_day_positive" CHECK ("day_no" >= 1);
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_position_positive" CHECK ("position" >= 1);
-- Times stay within one day. "Ends before it starts" is deliberately NOT a database rule:
-- it is a validator error, so a draft with that mistake is saved and reported (D40).
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_start_in_day" CHECK ("start_min" BETWEEN 0 AND 1439);
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_end_in_day" CHECK ("end_min" BETWEEN 0 AND 1439);
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_cost_non_negative" CHECK ("est_cost_per_person" >= 0);
-- A cost always says who entered it, and only a user can.
ALTER TABLE "plan_items" ADD CONSTRAINT "plan_items_cost_has_source" CHECK (("est_cost_per_person" IS NULL) = ("cost_source" IS NULL));
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_duration_non_negative" CHECK ("duration_s" >= 0);
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_distance_non_negative" CHECK ("distance_m" >= 0);
ALTER TABLE "plan_legs" ADD CONSTRAINT "plan_legs_two_items" CHECK ("from_item_id" <> "to_item_id");
