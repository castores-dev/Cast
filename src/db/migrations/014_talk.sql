-- The conversation between the CEO and the main agent, word for word. Until now the CEO's side of it was in
-- `ideas` and the agent's in the replies to them; those stay where they are and are shown as part of it.
CREATE TABLE talk (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  who         text NOT NULL CHECK (who IN ('ceo', 'agent', 'system')),
  text        text NOT NULL DEFAULT '',
  task_id     bigint REFERENCES tasks(id),              -- the task it is about
  payload     jsonb,                                    -- system: what has happened, for the page to put into words
  run_id      bigint REFERENCES runs(id) ON DELETE SET NULL, -- ceo: the run that got to read it; agent: the run it was said in
  seen_at     timestamptz,                              -- ceo: when the main agent got to read it
  answered_at timestamptz,                              -- ceo: when it said something to that
  missed      boolean NOT NULL DEFAULT false,           -- ceo: a run has read it and ended without an answer; it gets it once more
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX talk_project ON talk (project_id, created_at);
CREATE INDEX talk_unseen ON talk (project_id) WHERE who = 'ceo' AND seen_at IS NULL;

ALTER TABLE idea_attachments ADD COLUMN talk_id bigint REFERENCES talk(id) ON DELETE CASCADE;
ALTER TABLE idea_attachments DROP CONSTRAINT idea_attachments_owner;
ALTER TABLE idea_attachments ADD CONSTRAINT idea_attachments_owner CHECK (num_nonnulls(idea_id, decision_id, talk_id) = 1);
CREATE INDEX idea_attachments_talk ON idea_attachments (talk_id);

-- 'later' = kept for another time: nobody is told until the CEO starts it, which makes it a message like any other.
ALTER TABLE ideas DROP CONSTRAINT ideas_status_check;
ALTER TABLE ideas ADD CONSTRAINT ideas_status_check
  CHECK (status IN ('new', 'planned', 'merged', 'answered', 'clarify', 'rejected', 'ceo', 'closed', 'later'));

-- What is being done, in a phrase that fits the sidebar (short-names.ts).
ALTER TABLE tasks ADD COLUMN short text;
ALTER TABLE workers ADD COLUMN short text;
