ALTER TABLE "vehicles" ADD COLUMN "equisuiza_cod_tipo" text;--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "equisuiza_precio_promedio_cents" bigint;--> statement-breakpoint
ALTER TABLE "quote_insurer_settings" DROP COLUMN "blacklisted";