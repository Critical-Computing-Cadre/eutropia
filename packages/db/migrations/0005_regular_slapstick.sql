CREATE TABLE "held_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"from_seat_id" uuid NOT NULL,
	"to_seat_id" uuid NOT NULL,
	"answer_id" uuid NOT NULL,
	"stage_key" text NOT NULL,
	"question_key" text NOT NULL,
	"until_stage_key" text NOT NULL,
	"round" integer,
	"screen" text,
	"matched" jsonb,
	"made_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "held_items_answerId_toSeatId_unique" UNIQUE("answer_id","to_seat_id"),
	CONSTRAINT "held_items_screen" CHECK ("held_items"."screen" in ('flagged', 'withheld'))
);
--> statement-breakpoint
ALTER TABLE "held_items" ADD CONSTRAINT "held_items_world_id_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_items" ADD CONSTRAINT "held_items_from_seat_id_seats_id_fk" FOREIGN KEY ("from_seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_items" ADD CONSTRAINT "held_items_to_seat_id_seats_id_fk" FOREIGN KEY ("to_seat_id") REFERENCES "public"."seats"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_items" ADD CONSTRAINT "held_items_answer_id_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "held_items_to_seat_id_until_stage_key_index" ON "held_items" USING btree ("to_seat_id","until_stage_key");