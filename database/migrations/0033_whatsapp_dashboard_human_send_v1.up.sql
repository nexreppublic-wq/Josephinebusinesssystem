-- Additive channel integration only; Frozen Sales/Company Brain schemas are unchanged.
ALTER TABLE whatsapp_outbound_intents ALTER COLUMN source_event_id DROP NOT NULL;
ALTER TABLE whatsapp_outbound_intents ADD COLUMN actor text NOT NULL DEFAULT 'AI' CHECK (actor IN ('AI','HUMAN'));
ALTER TABLE whatsapp_outbound_intents ADD COLUMN actor_reference text;
ALTER TABLE whatsapp_outbound_intents ADD COLUMN ownership_revision integer CHECK (ownership_revision >= 0);
-- Bind legacy pending AI work to its current owner epoch. Subsequent ownership changes cancel it.
UPDATE whatsapp_outbound_intents i SET ownership_revision=o.revision
FROM whatsapp_conversation_ownership o WHERE o.conversation_id=i.conversation_id;
ALTER TABLE whatsapp_outbound_intents ADD CONSTRAINT whatsapp_human_intent_actor
CHECK ((actor='AI' AND source_event_id IS NOT NULL) OR
       (actor='HUMAN' AND actor_reference IS NOT NULL AND btrim(actor_reference)<>'' AND ownership_revision IS NOT NULL));
