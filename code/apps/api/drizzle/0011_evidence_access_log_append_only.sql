-- The access log is append-only, like the session log (forbid_log_change comes from 0003).
CREATE TRIGGER evidence_access_log_append_only BEFORE UPDATE OR DELETE ON evidence_access_log
  FOR EACH ROW EXECUTE FUNCTION forbid_log_change();
--> statement-breakpoint
CREATE TRIGGER evidence_access_log_no_truncate BEFORE TRUNCATE ON evidence_access_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_log_change();
