-- Safety net: a workspace never loses its last active admin. The service checks
-- first and locks the workspace row too, this trigger is the last line of defence.
-- Error code HS001 is our own SQLSTATE for "last_admin".
CREATE FUNCTION members_keep_last_admin() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
	IF OLD.role = 'admin' AND OLD.status = 'active' AND (
		TG_OP = 'DELETE'
		OR NEW.role <> 'admin'
		OR NEW.status <> 'active'
		OR NEW.workspace_id <> OLD.workspace_id
	) THEN
		-- Serializes two removals in the same workspace, so each one sees the
		-- result of the other. FOR NO KEY UPDATE does not block inserts that only
		-- need the workspace to exist.
		PERFORM 1 FROM workspaces WHERE id = OLD.workspace_id FOR NO KEY UPDATE;
		-- No workspace row: the workspace itself is being deleted and this member
		-- is removed by the cascade, which must not be blocked.
		IF NOT FOUND THEN
			IF TG_OP = 'DELETE' THEN
				RETURN OLD;
			END IF;
			RETURN NEW;
		END IF;
		IF NOT EXISTS (
			SELECT 1 FROM members
			WHERE workspace_id = OLD.workspace_id
				AND id <> OLD.id
				AND role = 'admin'
				AND status = 'active'
		) THEN
			RAISE EXCEPTION 'last_admin' USING ERRCODE = 'HS001';
		END IF;
	END IF;
	IF TG_OP = 'DELETE' THEN
		RETURN OLD;
	END IF;
	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER members_keep_last_admin
BEFORE UPDATE OF role, status, workspace_id OR DELETE ON members
FOR EACH ROW EXECUTE FUNCTION members_keep_last_admin();
