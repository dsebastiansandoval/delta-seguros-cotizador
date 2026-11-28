CREATE TYPE "public"."vehicle_type" AS ENUM('HATCHBACK', 'SEDAN', 'COUPE', 'STATION_WAGON', 'PICKUP', 'JEEP');--> statement-breakpoint
ALTER TABLE "vehicles" ADD COLUMN "vehicle_type" "vehicle_type";