CREATE TABLE "jobs" (
	"job_id" text PRIMARY KEY NOT NULL,
	"package_id" text NOT NULL,
	"leg" integer NOT NULL,
	"terms" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "packages" (
	"package_id" text PRIMARY KEY NOT NULL,
	"beneficiary" text NOT NULL
);
