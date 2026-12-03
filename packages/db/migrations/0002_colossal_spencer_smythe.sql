CREATE TABLE "check_tries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seat_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"try" integer NOT NULL,
	"option" text NOT NULL,
	"correct" boolean NOT NULL,
	"state" text NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "check_tries_seatId_stageKey_try_unique" UNIQUE("seat_id","stage_key","try")
);
--> statement-breakpoint
ALTER TABLE "rounds" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "check_tries" ADD CONSTRAINT "check_tries_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;