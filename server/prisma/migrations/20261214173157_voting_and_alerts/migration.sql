-- CreateEnum
CREATE TYPE "proposal_status" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "weather_alert_reason" AS ENUM ('rain_risk');

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "status" "proposal_status" NOT NULL DEFAULT 'open',
    "created_by_run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposal_options" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "details" JSONB,
    "plan_id" UUID,

    CONSTRAINT "proposal_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "votes" (
    "proposal_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "option_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "votes_pkey" PRIMARY KEY ("proposal_id","user_id")
);

-- CreateTable
CREATE TABLE "weather_alerts" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "plan_item_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" "weather_alert_reason" NOT NULL,
    "details" JSONB NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "weather_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "proposals_trip_id_created_at_idx" ON "proposals"("trip_id", "created_at");

-- CreateIndex
CREATE INDEX "proposals_created_by_run_id_idx" ON "proposals"("created_by_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_id_trip_id_key" ON "proposals"("id", "trip_id");

-- CreateIndex
CREATE INDEX "proposal_options_plan_id_idx" ON "proposal_options"("plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "proposal_options_id_proposal_id_key" ON "proposal_options"("id", "proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "proposal_options_proposal_id_position_key" ON "proposal_options"("proposal_id", "position");

-- CreateIndex
CREATE INDEX "votes_option_id_proposal_id_idx" ON "votes"("option_id", "proposal_id");

-- CreateIndex
CREATE INDEX "votes_trip_id_user_id_idx" ON "votes"("trip_id", "user_id");

-- CreateIndex
CREATE INDEX "weather_alerts_trip_id_resolved_idx" ON "weather_alerts"("trip_id", "resolved");

-- CreateIndex
CREATE INDEX "weather_alerts_plan_item_id_idx" ON "weather_alerts"("plan_item_id");

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_created_by_run_id_fkey" FOREIGN KEY ("created_by_run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_options" ADD CONSTRAINT "proposal_options_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposal_options" ADD CONSTRAINT "proposal_options_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_proposal_id_trip_id_fkey" FOREIGN KEY ("proposal_id", "trip_id") REFERENCES "proposals"("id", "trip_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_option_id_proposal_id_fkey" FOREIGN KEY ("option_id", "proposal_id") REFERENCES "proposal_options"("id", "proposal_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "votes" ADD CONSTRAINT "votes_trip_id_user_id_fkey" FOREIGN KEY ("trip_id", "user_id") REFERENCES "trip_members"("trip_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weather_alerts" ADD CONSTRAINT "weather_alerts_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "weather_alerts" ADD CONSTRAINT "weather_alerts_plan_item_id_fkey" FOREIGN KEY ("plan_item_id") REFERENCES "plan_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Custom rules, added by hand (Prisma does not model CHECK constraints or partial indexes).
-- A proposal has a closing time exactly when it is closed.
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_closed_at_when_closed" CHECK (("status" = 'closed') = ("closed_at" IS NOT NULL));
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_question_length" CHECK (char_length("question") BETWEEN 1 AND 300);
-- At most 4 options (PLAN.md section 9), numbered from 1.
ALTER TABLE "proposal_options" ADD CONSTRAINT "proposal_options_position_range" CHECK ("position" BETWEEN 1 AND 4);
ALTER TABLE "proposal_options" ADD CONSTRAINT "proposal_options_label_length" CHECK (char_length("label") BETWEEN 1 AND 120);
-- An alert has a resolving time exactly when it is resolved.
ALTER TABLE "weather_alerts" ADD CONSTRAINT "weather_alerts_resolved_at_when_resolved" CHECK ("resolved" = ("resolved_at" IS NOT NULL));
-- At most one open alert per item and reason, so the job can run again without duplicates.
CREATE UNIQUE INDEX "weather_alerts_one_open_per_item" ON "weather_alerts"("plan_item_id", "reason") WHERE NOT "resolved";
