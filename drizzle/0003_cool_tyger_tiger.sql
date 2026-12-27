-- Fase 7: cuentas de usuario y aislamiento de datos.
-- Escrita a mano a partir de lo generado por drizzle-kit: las filas existentes se asignan a un usuario "legacy"
-- (id nulo, sin contraseña válida) que el primer registro autorizado reclama. No se pierde ningún dato.

CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_lower" CHECK ("users"."email" = lower("users"."email"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uq" ON "users" USING btree ("email");--> statement-breakpoint
INSERT INTO "users" ("id", "email", "password_hash") VALUES ('00000000-0000-0000-0000-000000000000', 'legacy@invalid.local', '!');--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp(3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budgets" (
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"category_id" uuid,
	"monthly_limit" numeric(20, 4) NOT NULL,
	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp(3) with time zone,
	CONSTRAINT "budgets_user_id_scope_pk" PRIMARY KEY("user_id","scope"),
	CONSTRAINT "budgets_limit_positive" CHECK ("budgets"."monthly_limit" > 0),
	CONSTRAINT "budgets_scope_matches" CHECK (("budgets"."category_id" is null and "budgets"."scope" = 'global') or "budgets"."scope" = "budgets"."category_id"::text)
);
--> statement-breakpoint

-- Claves e índices anteriores (sin dueño)
ALTER TABLE "sync_queue" DROP CONSTRAINT "sync_queue_entity_valid";--> statement-breakpoint
DROP INDEX "expenses_spent_at_idx";--> statement-breakpoint
DROP INDEX "expenses_updated_at_idx";--> statement-breakpoint
DROP INDEX "categories_name_active_uq";--> statement-breakpoint
DROP INDEX "subcategories_category_name_active_uq";--> statement-breakpoint
DROP INDEX "sync_queue_entity_idx";--> statement-breakpoint
ALTER TABLE "entity_aliases" DROP CONSTRAINT "entity_aliases_entity_alias_id_pk";--> statement-breakpoint
ALTER TABLE "fx_rates" DROP CONSTRAINT "fx_rates_pkey";--> statement-breakpoint
ALTER TABLE "sync_queue" DROP CONSTRAINT "sync_queue_pkey";--> statement-breakpoint

-- Dueño de cada fila: las existentes pasan al usuario legacy; después se quita el DEFAULT (toda escritura futura debe indicarlo).
ALTER TABLE "categories" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "subcategories" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "fx_rates" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "sync_queue" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "entity_aliases" ADD COLUMN "user_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';--> statement-breakpoint
ALTER TABLE "categories" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "subcategories" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "expenses" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "fx_rates" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "sync_queue" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "entity_aliases" ALTER COLUMN "user_id" DROP DEFAULT;--> statement-breakpoint

-- Claves primarias compuestas
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_user_id_entity_alias_id_pk" PRIMARY KEY("user_id","entity","alias_id");--> statement-breakpoint
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_user_id_currency_pk" PRIMARY KEY("user_id","currency");--> statement-breakpoint
ALTER TABLE "sync_queue" ADD CONSTRAINT "sync_queue_user_id_op_id_pk" PRIMARY KEY("user_id","op_id");--> statement-breakpoint

-- Claves foráneas
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subcategories" ADD CONSTRAINT "subcategories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_queue" ADD CONSTRAINT "sync_queue_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "entity_aliases" ADD CONSTRAINT "entity_aliases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Índices (ahora por usuario) y restricción de entidades (agrega "budget")
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_expires_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "expenses_user_spent_at_idx" ON "expenses" USING btree ("user_id","spent_at");--> statement-breakpoint
CREATE INDEX "expenses_user_updated_at_idx" ON "expenses" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name_active_uq" ON "categories" USING btree ("user_id",lower("name")) WHERE "categories"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "subcategories_category_name_active_uq" ON "subcategories" USING btree ("user_id","category_id",lower("name")) WHERE "subcategories"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "sync_queue_entity_idx" ON "sync_queue" USING btree ("user_id","entity","entity_id");--> statement-breakpoint
ALTER TABLE "sync_queue" ADD CONSTRAINT "sync_queue_entity_valid" CHECK ("sync_queue"."entity" in ('expense', 'category', 'subcategory', 'budget', 'fx_rate'));
