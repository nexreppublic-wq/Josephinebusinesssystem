DO $$
DECLARE sales_constraint record;
BEGIN
  FOR sales_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'agent_registry'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%sales-consultant%NOT_INSTALLED%'
  LOOP
    EXECUTE format('ALTER TABLE agent_registry DROP CONSTRAINT %I', sales_constraint.conname);
  END LOOP;
END $$;

CREATE TABLE sales_runtime_snapshots (
  company_id text NOT NULL CHECK (btrim(company_id) <> ''),
  conversation_id text NOT NULL CHECK (btrim(conversation_id) <> ''),
  contact_id text NOT NULL CHECK (btrim(contact_id) <> ''),
  external_contact_id text NOT NULL CHECK (btrim(external_contact_id) <> ''),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  source text NOT NULL CHECK (source IN ('LOCAL_PREVIEW', 'STUDENT_RUNTIME')),
  revision integer NOT NULL CHECK (revision >= 0),
  owner_mode text NOT NULL CHECK (owner_mode IN ('AI', 'WAITING_HUMAN', 'HUMAN')),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (company_id, conversation_id),
  UNIQUE (company_id, external_contact_id)
);

CREATE INDEX sales_runtime_snapshots_owner_idx
  ON sales_runtime_snapshots(company_id, owner_mode, updated_at DESC);
