-- CreateEnum
CREATE TYPE "agent_trigger" AS ENUM ('user_request', 'constraint_change', 'forecast_alert');

-- CreateEnum
CREATE TYPE "agent_run_status" AS ENUM ('running', 'succeeded', 'failed', 'stopped');

-- CreateEnum
CREATE TYPE "agent_stop_reason" AS ENUM ('finished', 'replied', 'step_limit', 'time_limit', 'token_limit', 'user_stop', 'llm_error', 'internal_error', 'server_shutdown', 'server_restart');

-- CreateEnum
CREATE TYPE "agent_step_kind" AS ENUM ('model', 'tool');

-- CreateEnum
CREATE TYPE "message_role" AS ENUM ('user', 'agent');

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "created_by_run_id" UUID;

-- CreateTable
CREATE TABLE "agent_runs" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "triggered_by" UUID,
    "trigger" "agent_trigger" NOT NULL,
    "status" "agent_run_status" NOT NULL DEFAULT 'running',
    "stop_reason" "agent_stop_reason",
    "steps_used" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_steps" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "step_no" INTEGER NOT NULL,
    "kind" "agent_step_kind" NOT NULL,
    "tool_name" TEXT,
    "args" JSONB,
    "result_summary" JSONB,
    "reasoning" TEXT,
    "ok" BOOLEAN NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_messages" (
    "id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "user_id" UUID,
    "role" "message_role" NOT NULL,
    "content" TEXT NOT NULL,
    "run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_runs_trip_id_started_at_idx" ON "agent_runs"("trip_id", "started_at");

-- CreateIndex
CREATE INDEX "agent_runs_triggered_by_started_at_idx" ON "agent_runs"("triggered_by", "started_at");

-- CreateIndex
CREATE INDEX "agent_runs_started_at_idx" ON "agent_runs"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_steps_run_id_step_no_key" ON "agent_steps"("run_id", "step_no");

-- CreateIndex
CREATE INDEX "trip_messages_trip_id_created_at_idx" ON "trip_messages"("trip_id", "created_at");

-- CreateIndex
CREATE INDEX "trip_messages_run_id_idx" ON "trip_messages"("run_id");

-- CreateIndex
CREATE INDEX "plans_created_by_run_id_idx" ON "plans"("created_by_run_id");

-- AddForeignKey
ALTER TABLE "plans" ADD CONSTRAINT "plans_created_by_run_id_fkey" FOREIGN KEY ("created_by_run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_triggered_by_fkey" FOREIGN KEY ("triggered_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "trips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Custom rules, added by hand (Prisma does not model CHECK constraints or partial indexes).
-- At most one running agent run per trip (PLAN.md section 7). Starting a second one at the
-- same moment fails here, and the API answers 409.
CREATE UNIQUE INDEX "agent_runs_one_running_per_trip" ON "agent_runs"("trip_id") WHERE "status" = 'running';
-- A run has an end time and a stop reason exactly when it is no longer running.
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_finished_when_ended" CHECK (("status" = 'running') = ("finished_at" IS NULL));
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_reason_when_ended" CHECK (("status" = 'running') = ("stop_reason" IS NULL));
-- The status agrees with the stop reason (D46).
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_status_matches_reason" CHECK (
  ("status" <> 'succeeded' OR "stop_reason" IN ('finished', 'replied'))
  AND ("status" <> 'stopped' OR "stop_reason" = 'user_stop')
  AND ("status" <> 'failed' OR "stop_reason" NOT IN ('finished', 'replied', 'user_stop'))
);
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_counts_non_negative" CHECK ("steps_used" >= 0 AND "input_tokens" >= 0 AND "output_tokens" >= 0);
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_step_positive" CHECK ("step_no" >= 1);
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_latency_non_negative" CHECK ("latency_ms" >= 0);
-- Tool steps name their tool; model steps do not.
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_tool_name_for_tools" CHECK (("kind" = 'tool') = ("tool_name" IS NOT NULL));
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_content_length" CHECK (char_length("content") BETWEEN 1 AND 4000);
-- Agent messages have no author account.
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_agent_has_no_user" CHECK ("role" = 'user' OR "user_id" IS NULL);
