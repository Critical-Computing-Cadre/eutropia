ALTER TABLE "launches" ADD COLUMN "simulated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "chars" integer;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "withdraw_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "withdraw_asked_by" text;--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "withdrawn_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "participants_withdrawing" ON "participants" USING btree ("withdraw_asked_at") WHERE "participants"."withdraw_asked_at" is not null and "participants"."withdrawn_at" is null;