-- Which workspaces have a chat or a routine that a person deleted before a given time, for the daily purge of the hosted service. It
-- only adds one function and changes no row. Like the functions of 0020 it runs as the tables' owner, before a workspace is known, so
-- it is narrow: it gives the ids of workspaces, and nothing of a chat or a routine, nor how many there are. The purge itself still
-- runs inside each workspace. Only the scheduler's login may call it (db/roles.ts grants it again on each run).
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE FUNCTION "madison_workspaces_with_due_deletes"(deleted_before timestamp)
  RETURNS TABLE (workspace_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
  AS $$
    select s.workspace_id from public.madison_chat_sessions s where s.deleted_at < $1
    union
    select r.workspace_id from public.madison_chat_routines r where r.kind = 'routine' and r.deleted_at < $1
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "madison_workspaces_with_due_deletes"(timestamp) FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'madison_scheduler') THEN
    GRANT EXECUTE ON FUNCTION "madison_workspaces_with_due_deletes"(timestamp) TO madison_scheduler;
  END IF;
END $$;
