CREATE TABLE "evidence" (
	"evidence_id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"item" jsonb NOT NULL,
	"receipt" jsonb NOT NULL,
	"wrapped_key" text NOT NULL,
	CONSTRAINT "evidence_sha256_unique" UNIQUE("sha256")
);
--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("session_id") ON DELETE no action ON UPDATE no action;