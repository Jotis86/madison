CREATE TABLE "madison_mcp_servers" (
	"id" char(24) PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"host" text NOT NULL,
	"has_key" boolean NOT NULL,
	"own_network" boolean DEFAULT false NOT NULL,
	"tools" jsonb NOT NULL,
	"checked_at" timestamp NOT NULL,
	"problem" text,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "madison_mcp_servers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "madison_mcp_servers_workspace_name_idx" ON "madison_mcp_servers" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE POLICY "madison_own_workspace" ON "madison_mcp_servers" AS PERMISSIVE FOR ALL TO public USING ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), '')) WITH CHECK ((select not exists (select 1 from pg_roles r where r.rolname = 'madison_tenant' and (pg_has_role(session_user, r.oid, 'member') or pg_has_role(current_user, r.oid, 'member')))) or workspace_id = nullif(current_setting('app.workspace_id', true), ''));