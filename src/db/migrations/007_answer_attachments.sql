-- The CEO's answer to a decision card can carry files too (an open question answered with a
-- photo or a PDF). Same table and folder as the idea box; each file belongs to exactly one of them.
ALTER TABLE idea_attachments ALTER COLUMN idea_id DROP NOT NULL;
ALTER TABLE idea_attachments ADD COLUMN decision_id bigint REFERENCES decisions(id) ON DELETE CASCADE;
ALTER TABLE idea_attachments ADD CONSTRAINT idea_attachments_owner CHECK (num_nonnulls(idea_id, decision_id) = 1);
CREATE INDEX idea_attachments_decision ON idea_attachments (decision_id);
