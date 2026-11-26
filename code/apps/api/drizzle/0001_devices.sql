CREATE TABLE "devices" (
	"device_id" text PRIMARY KEY NOT NULL,
	"participant" text NOT NULL,
	"certificate" jsonb NOT NULL,
	"context" jsonb NOT NULL,
	"registered_at" bigint NOT NULL
);
