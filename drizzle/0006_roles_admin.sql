-- Fase 10: roles y nombre visible de las cuentas. Compatible con los datos existentes: todas quedan con role = 'user'.
-- La cuenta admin NO se crea acá (no se puede calcular un hash scrypt en SQL): la siembra `scripts/seed-admin.mjs` corre justo
-- después de esta migración con `npm run db:migrate` y es idempotente.
ALTER TABLE "users" ADD COLUMN "role" text DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_valid" CHECK ("users"."role" in ('user', 'admin'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_display_name_len" CHECK ("users"."display_name" is null or length("users"."display_name") between 1 and 80);