-- Logs are append-only: the database refuses to change or remove a row.
CREATE FUNCTION forbid_log_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END
$$;
--> statement-breakpoint
CREATE TRIGGER session_log_append_only BEFORE UPDATE OR DELETE ON session_log
  FOR EACH ROW EXECUTE FUNCTION forbid_log_change();
--> statement-breakpoint
CREATE TRIGGER session_log_no_truncate BEFORE TRUNCATE ON session_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_log_change();
