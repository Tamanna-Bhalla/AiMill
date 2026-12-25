-- Preserve prior decisions and orders when switching to the spend ledger.
ALTER TABLE quote ADD UNIQUE (organization_id, agent_id, id);
ALTER TABLE agent_spend DROP CONSTRAINT agent_spend_organization_id_quote_id_fkey,
  ADD FOREIGN KEY (organization_id, profile_id, quote_id) REFERENCES quote (organization_id, agent_id, id);

INSERT INTO agent_spend (organization_id,profile_id,quote_id,amount_paise,state,opened_at,closed_at)
SELECT q.organization_id,q.agent_id,q.id,q.total_paise,
  CASE WHEN o.id IS NOT NULL THEN 'spent' WHEN q.superseded_at IS NOT NULL THEN 'released' ELSE 'open' END,
  coalesce(q.requested_at,q.created_at), coalesce(o.created_at,q.superseded_at)
FROM quote q LEFT JOIN customer_order o ON o.quote_id=q.id
WHERE q.agent_id IS NOT NULL AND (q.requested_at IS NOT NULL OR o.id IS NOT NULL);
