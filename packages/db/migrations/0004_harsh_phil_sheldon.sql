CREATE TABLE "replacements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"launch_id" uuid NOT NULL,
	"replaced_world_id" uuid NOT NULL,
	"cell_key" text NOT NULL,
	"cell" jsonb NOT NULL,
	"made_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"taken_by_world_id" uuid,
	"taken_at" timestamp with time zone,
	CONSTRAINT "replacements_replacedWorldId_unique" UNIQUE("replaced_world_id"),
	CONSTRAINT "replacements_takenByWorldId_unique" UNIQUE("taken_by_world_id")
);
--> statement-breakpoint
ALTER TABLE "worlds" ADD COLUMN "replaces_world_id" uuid;--> statement-breakpoint
ALTER TABLE "replacements" ADD CONSTRAINT "replacements_launch_id_launches_id_fk" FOREIGN KEY ("launch_id") REFERENCES "public"."launches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacements" ADD CONSTRAINT "replacements_replaced_world_id_worlds_id_fk" FOREIGN KEY ("replaced_world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "replacements" ADD CONSTRAINT "replacements_taken_by_world_id_worlds_id_fk" FOREIGN KEY ("taken_by_world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replacements_launch_id_made_at_index" ON "replacements" USING btree ("launch_id","made_at") WHERE "replacements"."taken_by_world_id" is null;--> statement-breakpoint
ALTER TABLE "worlds" ADD CONSTRAINT "worlds_replaces_world_id_worlds_id_fk" FOREIGN KEY ("replaces_world_id") REFERENCES "public"."worlds"("id") ON DELETE no action ON UPDATE no action;