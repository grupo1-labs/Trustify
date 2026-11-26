CREATE TABLE "package_withdrawals" (
	"package_id" text PRIMARY KEY NOT NULL,
	"withdrawn_by" text NOT NULL,
	"withdrawn_at" bigint NOT NULL,
	"replaced_by" text
);
