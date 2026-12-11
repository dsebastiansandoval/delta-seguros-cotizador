ALTER TABLE "quote_insurer_settings" ADD COLUMN "api_blocked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quote_insurer_settings" ADD COLUMN "api_block_reason" text;