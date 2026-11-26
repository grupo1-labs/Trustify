CREATE TABLE "package_items" (
	"package_id" text NOT NULL,
	"item_id" text NOT NULL,
	"position" integer NOT NULL,
	"description" text NOT NULL,
	"salt" text NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "package_items_package_id_item_id_pk" PRIMARY KEY("package_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "decision" jsonb;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sender_position" jsonb;