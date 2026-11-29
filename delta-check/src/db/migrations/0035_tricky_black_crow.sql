CREATE TYPE "public"."fuel_type" AS ENUM('GASOLINA', 'DIESEL', 'HIBRIDO', 'ELECTRICO');--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "fuel_type" "fuel_type";