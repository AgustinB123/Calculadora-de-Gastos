CREATE TABLE "entity_aliases" (
	"entity" text NOT NULL,
	"alias_id" uuid NOT NULL,
	"canonical_id" uuid NOT NULL,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entity_aliases_entity_alias_id_pk" PRIMARY KEY("entity","alias_id"),
	CONSTRAINT "entity_aliases_entity_valid" CHECK ("entity_aliases"."entity" in ('category', 'subcategory')),
	CONSTRAINT "entity_aliases_not_self" CHECK ("entity_aliases"."alias_id" <> "entity_aliases"."canonical_id")
);
