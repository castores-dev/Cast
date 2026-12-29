-- How an agent looks on the dashboard: a figure made of parts (spec), or with a picture:
-- one the CEO uploaded, or one a model drew.
-- No row: the dashboard picks a figure itself.
CREATE TABLE agent_avatars (
  agent_id    bigint PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  spec        jsonb NOT NULL,
  image       bytea,             -- only with spec.kind = 'image' (square JPEG) or 'drawn' (PNG without a background)
  updated_at  timestamptz NOT NULL DEFAULT now()
);
