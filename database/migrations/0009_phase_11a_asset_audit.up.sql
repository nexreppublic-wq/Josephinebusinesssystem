CREATE TABLE asset_audit_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 asset_reference_id uuid NOT NULL REFERENCES asset_references(id) ON DELETE RESTRICT,
 event_type text NOT NULL,
 evidence jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION record_media_asset_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO asset_audit_events(asset_reference_id,event_type,evidence)
 VALUES(NEW.asset_reference_id,TG_OP,jsonb_build_object('version',NEW.version,'status',NEW.status,'current',NEW.is_current,'approvalId',NEW.approval_id,'uploadedBy',NEW.uploaded_by,'archivedAt',NEW.archived_at));
 RETURN NEW;
END;
$$;
CREATE TRIGGER asset_media_audit AFTER INSERT OR UPDATE ON asset_media_details FOR EACH ROW EXECUTE FUNCTION record_media_asset_audit();
