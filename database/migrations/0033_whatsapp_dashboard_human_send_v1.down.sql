-- Refuse a lossy rollback when Human send evidence exists; retain the data instead.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM whatsapp_outbound_intents WHERE actor='HUMAN') THEN
    RAISE EXCEPTION 'WHATSAPP_HUMAN_SEND_DATA_ROLLBACK_BLOCKED';
  END IF;
END $$;
ALTER TABLE whatsapp_outbound_intents DROP CONSTRAINT whatsapp_human_intent_actor;
ALTER TABLE whatsapp_outbound_intents DROP COLUMN ownership_revision;
ALTER TABLE whatsapp_outbound_intents DROP COLUMN actor_reference;
ALTER TABLE whatsapp_outbound_intents DROP COLUMN actor;
ALTER TABLE whatsapp_outbound_intents ALTER COLUMN source_event_id SET NOT NULL;
