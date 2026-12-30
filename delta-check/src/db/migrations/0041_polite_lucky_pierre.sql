CREATE TYPE "public"."kpi_cycle_status" AS ENUM('ABIERTO', 'ENCUESTA_ENVIADA', 'CORTE_CONGELADO', 'PENDIENTE_REVISION', 'APROBADO', 'NOTIFICADO', 'EXPORTADO');--> statement-breakpoint
CREATE TYPE "public"."kpi_indicator_source" AS ENUM('MANUAL', 'SURVEY', 'LEADS');--> statement-breakpoint
CREATE TABLE "kpi_agent_assignment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"freelance_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_cycle" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"period" text NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"cutoff_at" timestamp with time zone NOT NULL,
	"survey_send_at" timestamp with time zone,
	"payroll_month" text NOT NULL,
	"status" "kpi_cycle_status" DEFAULT 'ABIERTO' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_employee_config" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"fixed_salary_cents" bigint NOT NULL,
	"bonus_rate_percent" numeric(5, 2) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_indicator" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"weight" numeric(5, 2) NOT NULL,
	"source" "kpi_indicator_source" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_manual_rating" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"indicator_id" uuid NOT NULL,
	"score" integer NOT NULL,
	"comment" text,
	"author_user_id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_payout" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"salary_snapshot_cents" bigint NOT NULL,
	"rate_snapshot_percent" numeric(5, 2) NOT NULL,
	"s_total" numeric(6, 2) NOT NULL,
	"f_percent" numeric(5, 2) NOT NULL,
	"bonus_max_cents" bigint NOT NULL,
	"bonus_gross_cents" bigint NOT NULL,
	"approved_by_user_id" uuid,
	"approved_at" timestamp with time zone,
	"status" text DEFAULT 'BORRADOR' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_plan" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_result" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"indicator_id" uuid NOT NULL,
	"raw_note" numeric(4, 2) NOT NULL,
	"weight" numeric(5, 2) NOT NULL,
	"weighted_points" numeric(6, 2) NOT NULL,
	"source_snapshot" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kpi_agent_assignment" ADD CONSTRAINT "kpi_agent_assignment_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_agent_assignment" ADD CONSTRAINT "kpi_agent_assignment_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_agent_assignment" ADD CONSTRAINT "kpi_agent_assignment_freelance_id_users_id_fk" FOREIGN KEY ("freelance_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_cycle" ADD CONSTRAINT "kpi_cycle_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_employee_config" ADD CONSTRAINT "kpi_employee_config_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_employee_config" ADD CONSTRAINT "kpi_employee_config_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_indicator" ADD CONSTRAINT "kpi_indicator_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_indicator" ADD CONSTRAINT "kpi_indicator_plan_id_kpi_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."kpi_plan"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_manual_rating" ADD CONSTRAINT "kpi_manual_rating_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_manual_rating" ADD CONSTRAINT "kpi_manual_rating_cycle_id_kpi_cycle_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."kpi_cycle"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_manual_rating" ADD CONSTRAINT "kpi_manual_rating_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_manual_rating" ADD CONSTRAINT "kpi_manual_rating_indicator_id_kpi_indicator_id_fk" FOREIGN KEY ("indicator_id") REFERENCES "public"."kpi_indicator"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_manual_rating" ADD CONSTRAINT "kpi_manual_rating_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_payout" ADD CONSTRAINT "kpi_payout_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_payout" ADD CONSTRAINT "kpi_payout_cycle_id_kpi_cycle_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."kpi_cycle"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_payout" ADD CONSTRAINT "kpi_payout_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_payout" ADD CONSTRAINT "kpi_payout_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_plan" ADD CONSTRAINT "kpi_plan_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_plan" ADD CONSTRAINT "kpi_plan_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_result" ADD CONSTRAINT "kpi_result_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_result" ADD CONSTRAINT "kpi_result_cycle_id_kpi_cycle_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."kpi_cycle"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_result" ADD CONSTRAINT "kpi_result_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_result" ADD CONSTRAINT "kpi_result_indicator_id_kpi_indicator_id_fk" FOREIGN KEY ("indicator_id") REFERENCES "public"."kpi_indicator"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_agent_assignment_employee_freelance_idx" ON "kpi_agent_assignment" USING btree ("employee_id","freelance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_cycle_org_period_idx" ON "kpi_cycle" USING btree ("organization_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_manual_rating_cycle_indicator_idx" ON "kpi_manual_rating" USING btree ("cycle_id","indicator_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_payout_cycle_employee_idx" ON "kpi_payout" USING btree ("cycle_id","employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_result_cycle_indicator_idx" ON "kpi_result" USING btree ("cycle_id","indicator_id");