CREATE TABLE sales_runtime_turns (
  id uuid PRIMARY KEY,
  company_id text NOT NULL CHECK (btrim(company_id) <> ''),
  conversation_id text NOT NULL CHECK (btrim(conversation_id) <> ''),
  turn_number integer NOT NULL CHECK (turn_number > 0),
  status text NOT NULL CHECK (status IN ('COMPLETED','HUMAN_ASSIST','AI_PAUSED','FAILED_SAFE')),
  provider_calls integer NOT NULL CHECK (provider_calls >= 0),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  created_at timestamptz NOT NULL,
  UNIQUE (company_id, conversation_id, turn_number),
  FOREIGN KEY (company_id, conversation_id)
    REFERENCES sales_runtime_snapshots(company_id, conversation_id)
    DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX sales_runtime_turns_company_conversation_idx
  ON sales_runtime_turns(company_id, conversation_id, turn_number);
