CREATE TABLE "eval_usage" (
	"chat_id" uuid PRIMARY KEY NOT NULL,
	"usage" jsonb NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "eval_usage" ADD CONSTRAINT "eval_usage_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;