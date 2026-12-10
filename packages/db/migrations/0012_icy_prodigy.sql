CREATE TABLE "script_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"line" integer NOT NULL,
	"seat_id" uuid NOT NULL,
	"typing_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"typed_at" timestamp with time zone,
	"taken_at" timestamp with time zone,
	"taken_by" text,
	"done_at" timestamp with time zone,
	"outcome" text,
	"message_id" uuid,
	CONSTRAINT "script_lines_worldId_stageKey_line_unique" UNIQUE("world_id","stage_key","line")
);
--> statement-breakpoint
ALTER TABLE "participants" ADD COLUMN "scripted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "script_lines" ADD CONSTRAINT "script_lines_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_lines" ADD CONSTRAINT "script_lines_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "script_lines" ADD CONSTRAINT "script_lines_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "script_lines_due" ON "script_lines" USING btree ("typing_at") WHERE "script_lines"."done_at" is null;