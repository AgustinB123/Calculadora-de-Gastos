-- Fase 11: nombre y apellido en el perfil. Compatible con los datos existentes: todas las cuentas quedan con '-' hasta que lo completen.
ALTER TABLE "users" ADD COLUMN "first_name" text DEFAULT '-' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_name" text DEFAULT '-' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_first_name_len" CHECK (length("users"."first_name") between 1 and 40);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_last_name_len" CHECK (length("users"."last_name") between 1 and 40);