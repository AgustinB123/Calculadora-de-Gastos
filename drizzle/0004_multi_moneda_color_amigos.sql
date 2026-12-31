-- Fase 8: monedas personalizadas, color de categorías y gastos compartidos.
-- Compatible con datos existentes: solo agrega tablas y una columna nullable (categories.color) y AMPLÍA constraints
-- (el formato de moneda pasa de 3 letras a 3-10 caracteres alfanuméricos; toda fila actual lo cumple, y el CHECK de
-- sync_queue.entity suma 'currency'). No se modifica ni se borra ninguna fila.

CREATE TABLE "custom_currencies" (
	"user_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"flag" text NOT NULL,
	"decimals" integer DEFAULT 2 NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3) with time zone,
	CONSTRAINT "custom_currencies_user_id_code_pk" PRIMARY KEY("user_id","code"),
	CONSTRAINT "custom_currencies_code_format" CHECK ("custom_currencies"."code" ~ '^[A-Z][A-Z0-9]{2,9}$'),
	CONSTRAINT "custom_currencies_decimals" CHECK ("custom_currencies"."decimals" between 0 and 4),
	CONSTRAINT "custom_currencies_name_not_blank" CHECK (length(btrim("custom_currencies"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_proofs" (
	"share_id" uuid PRIMARY KEY NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"uploaded_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_proofs_mime_valid" CHECK ("payment_proofs"."mime" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "payment_proofs_size" CHECK ("payment_proofs"."size" between 1 and 2097152)
);
--> statement-breakpoint
CREATE TABLE "shared_expenses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"creator_id" uuid NOT NULL,
	"description" text NOT NULL,
	"total_amount" numeric(20, 4) NOT NULL,
	"currency" text NOT NULL,
	"payment_info" text NOT NULL,
	"spent_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_expenses_currency_format" CHECK ("shared_expenses"."currency" ~ '^[A-Z][A-Z0-9]{2,9}$'),
	CONSTRAINT "shared_expenses_total_positive" CHECK ("shared_expenses"."total_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "shared_shares" (
	"id" uuid PRIMARY KEY NOT NULL,
	"expense_id" uuid NOT NULL,
	"debtor_id" uuid NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"marked_paid_at" timestamp(3) with time zone,
	"confirmed_at" timestamp(3) with time zone,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_shares_amount_positive" CHECK ("shared_shares"."amount" > 0),
	CONSTRAINT "shared_shares_status_valid" CHECK ("shared_shares"."status" in ('pending', 'marked_paid', 'paid'))
);
--> statement-breakpoint
ALTER TABLE "expenses" DROP CONSTRAINT "expenses_currency_format";--> statement-breakpoint
ALTER TABLE "fx_rates" DROP CONSTRAINT "fx_rates_currency_format";--> statement-breakpoint
ALTER TABLE "sync_queue" DROP CONSTRAINT "sync_queue_entity_valid";--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "custom_currencies" ADD CONSTRAINT "custom_currencies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_proofs" ADD CONSTRAINT "payment_proofs_share_id_shared_shares_id_fk" FOREIGN KEY ("share_id") REFERENCES "public"."shared_shares"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD CONSTRAINT "shared_expenses_creator_id_users_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_shares" ADD CONSTRAINT "shared_shares_expense_id_shared_expenses_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."shared_expenses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_shares" ADD CONSTRAINT "shared_shares_debtor_id_users_id_fk" FOREIGN KEY ("debtor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shared_expenses_creator_idx" ON "shared_expenses" USING btree ("creator_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_shares_expense_debtor_uq" ON "shared_shares" USING btree ("expense_id","debtor_id");--> statement-breakpoint
CREATE INDEX "shared_shares_debtor_idx" ON "shared_shares" USING btree ("debtor_id","created_at");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_color_format" CHECK ("categories"."color" is null or "categories"."color" ~ '^#[0-9a-fA-F]{6}$');--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_currency_format" CHECK ("expenses"."currency" ~ '^[A-Z][A-Z0-9]{2,9}$');--> statement-breakpoint
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_currency_format" CHECK ("fx_rates"."currency" ~ '^[A-Z][A-Z0-9]{2,9}$');--> statement-breakpoint
ALTER TABLE "sync_queue" ADD CONSTRAINT "sync_queue_entity_valid" CHECK ("sync_queue"."entity" in ('expense', 'category', 'subcategory', 'budget', 'fx_rate', 'currency'));