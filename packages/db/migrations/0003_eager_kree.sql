CREATE TABLE "mediations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"mediator" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"proposed" text,
	"checks" jsonb,
	"matched" text[],
	"call_id" uuid,
	"due_by" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "mediations_messageId_mediator_unique" UNIQUE("message_id","mediator")
);
--> statement-breakpoint
ALTER TABLE "model_jobs" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "mediations" ADD CONSTRAINT "mediations_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mediations" ADD CONSTRAINT "mediations_call_id_model_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."model_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_jobs" ADD CONSTRAINT "model_jobs_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE no action ON UPDATE no action;