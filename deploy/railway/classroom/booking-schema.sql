-- Cloud classroom fresh-install baseline only. Not a runtime upgrade for existing Volumes.
CREATE TABLE student_bookings (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES meta_workspaces(id) ON DELETE RESTRICT,
  client_request_id uuid NOT NULL,
  request_digest text NOT NULL CHECK (request_digest ~ '^[a-f0-9]{64}$'),
  service_name text NOT NULL CHECK (length(btrim(service_name)) BETWEEN 1 AND 160),
  contact_name text NOT NULL CHECK (length(btrim(contact_name)) BETWEEN 1 AND 160),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 80),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  status text NOT NULL CHECK (status IN ('CONFIRMED','CANCELLED')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (workspace_id,client_request_id),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '12 hours'),
  CHECK (updated_at >= created_at)
);
CREATE INDEX student_bookings_workspace_time ON student_bookings(workspace_id,starts_at);
COMMENT ON TABLE student_bookings IS 'NEXREP_CLOUD_CLASSROOM_BOOKING_V1';
