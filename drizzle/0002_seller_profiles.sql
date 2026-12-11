CREATE TABLE "seller_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"company_name" text NOT NULL,
	"logo_data_url" text,
	"letterhead" jsonb,
	"address" text DEFAULT '' NOT NULL,
	"state" text DEFAULT '' NOT NULL,
	"state_is_ut" boolean DEFAULT false NOT NULL,
	"country" text DEFAULT 'India' NOT NULL,
	"gstin" text,
	"pan" text,
	"email" text,
	"phone" text,
	"bank_details" text DEFAULT '' NOT NULL,
	"payment_instructions" text DEFAULT '' NOT NULL,
	"invoice_prefix" text NOT NULL,
	"next_invoice_seq" integer DEFAULT 1 NOT NULL,
	"default_terms" text DEFAULT '' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "seller_profile_id" uuid;--> statement-breakpoint
ALTER TABLE "seller_profiles" ADD CONSTRAINT "seller_profiles_org_id_organisations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organisations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "seller_profiles_org_idx" ON "seller_profiles" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_seller_profile_id_seller_profiles_id_fk" FOREIGN KEY ("seller_profile_id") REFERENCES "public"."seller_profiles"("id") ON DELETE no action ON UPDATE no action;