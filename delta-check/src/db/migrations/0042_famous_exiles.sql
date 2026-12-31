CREATE TYPE "public"."kpi_survey_invitation_status" AS ENUM('PENDIENTE', 'ENVIADA', 'RESPONDIDA', 'SUSTITUIDA', 'EXPIRADA');--> statement-breakpoint
CREATE TABLE "kpi_survey_invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"freelance_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"token_expires_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"status" "kpi_survey_invitation_status" DEFAULT 'PENDIENTE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_survey_question" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_survey_response" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invitation_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"score" integer,
	"no_applicable" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kpi_survey_substitution" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cycle_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"freelance_id" uuid NOT NULL,
	"score" integer NOT NULL,
	"reason" text,
	"author_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kpi_survey_invitation" ADD CONSTRAINT "kpi_survey_invitation_cycle_id_kpi_cycle_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."kpi_cycle"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_invitation" ADD CONSTRAINT "kpi_survey_invitation_freelance_id_users_id_fk" FOREIGN KEY ("freelance_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_question" ADD CONSTRAINT "kpi_survey_question_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_question" ADD CONSTRAINT "kpi_survey_question_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_response" ADD CONSTRAINT "kpi_survey_response_invitation_id_kpi_survey_invitation_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."kpi_survey_invitation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_response" ADD CONSTRAINT "kpi_survey_response_question_id_kpi_survey_question_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."kpi_survey_question"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_substitution" ADD CONSTRAINT "kpi_survey_substitution_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_substitution" ADD CONSTRAINT "kpi_survey_substitution_cycle_id_kpi_cycle_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."kpi_cycle"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_substitution" ADD CONSTRAINT "kpi_survey_substitution_employee_id_users_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_substitution" ADD CONSTRAINT "kpi_survey_substitution_freelance_id_users_id_fk" FOREIGN KEY ("freelance_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kpi_survey_substitution" ADD CONSTRAINT "kpi_survey_substitution_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_survey_invitation_cycle_freelance_idx" ON "kpi_survey_invitation" USING btree ("cycle_id","freelance_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_survey_invitation_token_hash_idx" ON "kpi_survey_invitation" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_survey_response_invitation_question_idx" ON "kpi_survey_response" USING btree ("invitation_id","question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "kpi_survey_substitution_cycle_freelance_employee_idx" ON "kpi_survey_substitution" USING btree ("cycle_id","freelance_id","employee_id");