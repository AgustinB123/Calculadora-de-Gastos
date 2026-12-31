-- Fase 9: moneda del alias, aclaración y cotizaciones de referencia en gastos compartidos.
-- Compatible con la 0004 y sus datos: columnas nuevas; los gastos compartidos que ya existen cobran en su propia
-- moneda (payment_currency = currency), sin aclaración y sin cotizaciones. No se borra ni modifica nada más.
ALTER TABLE "shared_expenses" ADD COLUMN "payment_currency" text;--> statement-breakpoint
UPDATE "shared_expenses" SET "payment_currency" = "currency" WHERE "payment_currency" IS NULL;--> statement-breakpoint
ALTER TABLE "shared_expenses" ALTER COLUMN "payment_currency" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD COLUMN "payment_note" text;--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD COLUMN "rates" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD CONSTRAINT "shared_expenses_payment_currency_format" CHECK ("shared_expenses"."payment_currency" ~ '^[A-Z][A-Z0-9]{2,9}$');--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD CONSTRAINT "shared_expenses_payment_note_len" CHECK ("shared_expenses"."payment_note" is null or length("shared_expenses"."payment_note") <= 200);--> statement-breakpoint
ALTER TABLE "shared_expenses" ADD CONSTRAINT "shared_expenses_rates_object" CHECK (jsonb_typeof("shared_expenses"."rates") = 'object');