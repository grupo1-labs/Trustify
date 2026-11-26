CREATE TABLE "approvals" (
	"session_id" uuid NOT NULL,
	"role" text NOT NULL,
	"address" text NOT NULL,
	"participant_signature" text NOT NULL,
	"device_id" text NOT NULL,
	"device_signature" text NOT NULL,
	"viewed_at" bigint NOT NULL,
	"signed_at" bigint NOT NULL,
	"received_at" bigint NOT NULL,
	CONSTRAINT "approvals_session_id_role_pk" PRIMARY KEY("session_id","role")
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "tx_hash" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "error" jsonb;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "finalization" jsonb;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("session_id") ON DELETE no action ON UPDATE no action;