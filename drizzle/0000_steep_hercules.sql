CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3) with time zone,
	"name" text NOT NULL,
	CONSTRAINT "categories_name_not_blank" CHECK (length(btrim("categories"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3) with time zone,
	"description" text NOT NULL,
	"category_id" uuid NOT NULL,
	"subcategory_id" uuid,
	"currency" text NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"fx_to_base_snapshot" numeric(20, 8) NOT NULL,
	"base_amount_snapshot" numeric(20, 4) NOT NULL,
	"spent_at" timestamp(3) with time zone NOT NULL,
	CONSTRAINT "expenses_currency_format" CHECK ("expenses"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "expenses_amount_non_negative" CHECK ("expenses"."amount" >= 0),
	CONSTRAINT "expenses_fx_positive" CHECK ("expenses"."fx_to_base_snapshot" > 0),
	CONSTRAINT "expenses_base_amount_non_negative" CHECK ("expenses"."base_amount_snapshot" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fx_rates" (
	"currency" text PRIMARY KEY NOT NULL,
	"rate_to_base" numeric(20, 8) NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_rates_currency_format" CHECK ("fx_rates"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "fx_rates_rate_positive" CHECK ("fx_rates"."rate_to_base" > 0)
);
--> statement-breakpoint
CREATE TABLE "subcategories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3) with time zone,
	"category_id" uuid NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "subcategories_name_not_blank" CHECK (length(btrim("subcategories"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "sync_queue" (
	"op_id" uuid PRIMARY KEY NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"payload" jsonb NOT NULL,
	"sync_status" text DEFAULT 'pending' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	CONSTRAINT "sync_queue_entity_valid" CHECK ("sync_queue"."entity" in ('expense', 'category', 'subcategory', 'fx_rate')),
	CONSTRAINT "sync_queue_operation_valid" CHECK ("sync_queue"."operation" in ('create', 'update', 'delete')),
	CONSTRAINT "sync_queue_status_valid" CHECK ("sync_queue"."sync_status" in ('pending', 'synced', 'error')),
	CONSTRAINT "sync_queue_retry_non_negative" CHECK ("sync_queue"."retry_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_subcategory_id_subcategories_id_fk" FOREIGN KEY ("subcategory_id") REFERENCES "public"."subcategories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subcategories" ADD CONSTRAINT "subcategories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name_active_uq" ON "categories" USING btree (lower("name")) WHERE "categories"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "expenses_spent_at_idx" ON "expenses" USING btree ("spent_at");--> statement-breakpoint
CREATE INDEX "expenses_category_idx" ON "expenses" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "expenses_updated_at_idx" ON "expenses" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "subcategories_category_name_active_uq" ON "subcategories" USING btree ("category_id",lower("name")) WHERE "subcategories"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "sync_queue_status_idx" ON "sync_queue" USING btree ("sync_status","created_at");--> statement-breakpoint
CREATE INDEX "sync_queue_entity_idx" ON "sync_queue" USING btree ("entity","entity_id");