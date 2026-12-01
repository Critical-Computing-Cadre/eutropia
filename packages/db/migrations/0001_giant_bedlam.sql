CREATE TABLE "rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"number" integer NOT NULL,
	"practice" boolean DEFAULT false NOT NULL,
	"map" text NOT NULL,
	"roles" jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"reached" boolean,
	"deviation_pct" numeric,
	CONSTRAINT "rounds_worldId_stageKey_unique" UNIQUE("world_id","stage_key")
);
--> statement-breakpoint
CREATE TABLE "strokes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"world_id" uuid NOT NULL,
	"seat_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"client_id" text NOT NULL,
	"kind" text NOT NULL,
	"points" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "strokes_clientId_unique" UNIQUE("client_id")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "stage_key" text;--> statement-breakpoint
ALTER TABLE "worlds" ADD COLUMN "first_seat" text;--> statement-breakpoint
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strokes" ADD CONSTRAINT "strokes_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "strokes" ADD CONSTRAINT "strokes_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "strokes_seat_id_stage_key_id_index" ON "strokes" USING btree ("seat_id","stage_key","id");