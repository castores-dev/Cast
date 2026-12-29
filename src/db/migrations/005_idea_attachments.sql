-- Files the CEO drops into the idea box (text, markdown, PDF, photos). Stored on disk in the
-- project workspace; agents read them with their own file tools.
CREATE TABLE idea_attachments (
  id          bigserial PRIMARY KEY,
  idea_id     bigint NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
  filename    text NOT NULL,
  mime        text NOT NULL,
  size        int NOT NULL,
  path        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idea_attachments_idea ON idea_attachments (idea_id);
