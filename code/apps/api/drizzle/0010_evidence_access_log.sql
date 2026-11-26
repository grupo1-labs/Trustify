CREATE TABLE "evidence_access_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"sha256" text NOT NULL,
	"version_id" text NOT NULL,
	"address" text NOT NULL,
	"at" bigint NOT NULL
);
