-- An idea that needs the CEO's answer names the card with the question; once that is answered it no longer waits.
-- New statuses: 'answered' = the reply was all there was to do, 'closed' = the CEO put it away.
ALTER TABLE ideas ADD COLUMN decision_id bigint REFERENCES decisions(id);
ALTER TABLE ideas DROP CONSTRAINT ideas_status_check;
ALTER TABLE ideas ADD CONSTRAINT ideas_status_check
  CHECK (status IN ('new', 'planned', 'merged', 'answered', 'clarify', 'rejected', 'ceo', 'closed'));
-- until now the number of the card only stood in the reply
UPDATE ideas i SET decision_id = d.id FROM decisions d
 WHERE i.status = 'clarify' AND d.project_id = i.project_id AND d.id = substring(i.note from '卡 ?#(\d{1,9})')::bigint;
