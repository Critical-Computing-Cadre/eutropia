CREATE TABLE "draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"seat_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "draws_worldId_stageKey_unique" UNIQUE("world_id","stage_key")
);
--> statement-breakpoint
CREATE TABLE "ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"launch_id" uuid NOT NULL,
	"world_id" uuid NOT NULL,
	"participant_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"draw_id" uuid NOT NULL,
	"payment_id" uuid,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ledger_participantId_reason_unique" UNIQUE("participant_id","reason"),
	CONSTRAINT "ledger_amount_cents" CHECK ("ledger"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"launch_id" uuid NOT NULL,
	"world_id" uuid NOT NULL,
	"prolific_bonus_id" text,
	"amount_cents" integer NOT NULL,
	"total_cents" integer,
	"status" text NOT NULL,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"paying_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"settled_by" text,
	CONSTRAINT "payments_prolificBonusId_unique" UNIQUE("prolific_bonus_id"),
	CONSTRAINT "payments_status" CHECK ("payments"."status" in ('refused', 'set-up', 'paying', 'paid', 'uncertain', 'failed')),
	CONSTRAINT "payments_amount_cents" CHECK ("payments"."amount_cents" >= 0),
	CONSTRAINT "payments_total_cents" CHECK ("payments"."total_cents" >= 0),
	CONSTRAINT "payments_problem" CHECK (char_length("payments"."problem") <= 500)
);
--> statement-breakpoint
CREATE TABLE "prolific_status" (
	"key" text PRIMARY KEY DEFAULT 'prolific' NOT NULL,
	"token_refused_at" timestamp with time zone,
	"problem" text,
	CONSTRAINT "prolific_status_one_row" CHECK ("prolific_status"."key" = 'prolific'),
	CONSTRAINT "prolific_status_problem" CHECK (char_length("prolific_status"."problem") <= 500)
);
--> statement-breakpoint
ALTER TABLE "launches" ADD COLUMN "payments_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "launches" ADD COLUMN "payments_paused_by" text;--> statement-breakpoint
ALTER TABLE "draws" ADD CONSTRAINT "draws_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draws" ADD CONSTRAINT "draws_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_launch_id_launches_id_fk" FOREIGN KEY ("launch_id") REFERENCES "public"."launches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_draw_id_draws_id_fk" FOREIGN KEY ("draw_id") REFERENCES "public"."draws"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger" ADD CONSTRAINT "ledger_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_launch_id_launches_id_fk" FOREIGN KEY ("launch_id") REFERENCES "public"."launches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_live" ON "payments" USING btree ("world_id") WHERE "payments"."status" not in ('refused', 'failed');