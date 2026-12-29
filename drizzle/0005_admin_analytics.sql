ALTER TABLE "admin_audit_log" ADD COLUMN "admin_email" text;--> statement-breakpoint
ALTER TABLE "admin_audit_log" ADD COLUMN "target_email" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "step_up_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "events_app_opened_user_day_uq" ON "events" USING btree ("user_id",(("created_at" AT TIME ZONE 'UTC')::date)) WHERE "events"."type" = 'app_opened' AND "events"."user_id" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION admin_audit_log_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'admin_audit_log is append-only';
  END IF;
  -- The only allowed change is the foreign-key SET NULL when a referenced user is deleted.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.admin_email IS DISTINCT FROM OLD.admin_email
     OR NEW.action IS DISTINCT FROM OLD.action
     OR NEW.target_email IS DISTINCT FROM OLD.target_email
     OR NEW.details IS DISTINCT FROM OLD.details
     OR NEW.ip IS DISTINCT FROM OLD.ip
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.admin_id IS DISTINCT FROM OLD.admin_id AND NEW.admin_id IS NOT NULL)
     OR (NEW.target_user_id IS DISTINCT FROM OLD.target_user_id AND NEW.target_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'admin_audit_log is append-only';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER admin_audit_log_no_change BEFORE UPDATE OR DELETE ON "admin_audit_log"
  FOR EACH ROW EXECUTE FUNCTION admin_audit_log_guard();--> statement-breakpoint
CREATE TRIGGER admin_audit_log_no_truncate BEFORE TRUNCATE ON "admin_audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_log_guard();
