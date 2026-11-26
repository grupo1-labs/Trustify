CREATE TABLE "presence_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"role" text NOT NULL,
	"issued_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"used_at" bigint
);
--> statement-breakpoint
CREATE TABLE "session_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"at" bigint NOT NULL,
	"event" text NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"package_id" text NOT NULL,
	"to_job_id" text NOT NULL,
	"sender" text NOT NULL,
	"sender_device" text NOT NULL,
	"receiver" text,
	"receiver_device" text,
	"challenge" text NOT NULL,
	"opened_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	CONSTRAINT "sessions_challenge_unique" UNIQUE("challenge")
);
--> statement-breakpoint
ALTER TABLE "presence_nonces" ADD CONSTRAINT "presence_nonces_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_log" ADD CONSTRAINT "session_log_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_one_live_per_package" ON "sessions" USING btree ("package_id") WHERE state in ('OPEN', 'PRESENCE_OK', 'DECIDED', 'READY_TO_SIGN', 'SIGNED', 'SUBMITTED');