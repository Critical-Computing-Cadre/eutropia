CREATE TABLE "windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"seat_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"line" integer NOT NULL,
	"asked_by" uuid NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closes_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"how" text,
	"quick_key" text,
	"message_id" uuid,
	"closed_at" timestamp with time zone,
	"outcome" text,
	CONSTRAINT "windows_worldId_stageKey_unique" UNIQUE("world_id","stage_key")
);
--> statement-breakpoint
ALTER TABLE "windows" ADD CONSTRAINT "windows_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "windows" ADD CONSTRAINT "windows_seat_id_seats_id_fk" FOREIGN KEY ("seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "windows" ADD CONSTRAINT "windows_asked_by_messages_id_fk" FOREIGN KEY ("asked_by") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "windows" ADD CONSTRAINT "windows_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "windows_closing" ON "windows" USING btree ("closes_at") WHERE "windows"."closed_at" is null;