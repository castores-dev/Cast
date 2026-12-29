-- Proposal 001 (approved 2026-12-21): shared memory kept by an archivist, append-only notebooks,
-- and one-shot workers that get a hand-picked context and return only what was asked for.

ALTER TABLE agents DROP CONSTRAINT agents_role_check;
ALTER TABLE agents ADD CONSTRAINT agents_role_check CHECK (role IN ('director', 'lead', 'archivist'));

-- The runtime freezes a session's system prompt at its first turn, so a changed role starts a new
-- session (role_hash), and shared-memory updates reach resumed sessions in the wake prompt (memory_rev).
ALTER TABLE agents ADD COLUMN role_hash text;
ALTER TABLE agents ADD COLUMN memory_rev text;

-- Each agent's notebook. Entries can never be edited or deleted; only the review fields change.
CREATE TABLE notebook_entries (
  id             bigserial PRIMARY KEY,
  agent_id       bigint NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('fact', 'convention', 'pitfall', 'decision', 'handoff', 'note', 'receipt')),
  text           text NOT NULL,
  evidence       text NOT NULL DEFAULT '',
  task_id        bigint REFERENCES tasks(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  submitted_at   timestamptz,
  submit_reason  text,
  review_status  text CHECK (review_status IN ('pending', 'accepted', 'merged', 'rejected')),
  review_note    text,
  reviewed_at    timestamptz
);
CREATE INDEX notebook_by_agent ON notebook_entries (agent_id, id DESC);
CREATE INDEX notebook_pending ON notebook_entries (review_status) WHERE review_status = 'pending';

CREATE FUNCTION notebook_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notebook entries cannot be deleted';
  END IF;
  IF NEW.agent_id <> OLD.agent_id OR NEW.kind <> OLD.kind OR NEW.text <> OLD.text
     OR NEW.evidence <> OLD.evidence OR NEW.created_at <> OLD.created_at
     OR NEW.task_id IS DISTINCT FROM OLD.task_id THEN
    RAISE EXCEPTION 'notebook entries cannot be edited';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER notebook_append_only BEFORE UPDATE OR DELETE ON notebook_entries
  FOR EACH ROW EXECUTE FUNCTION notebook_append_only();

-- One-shot workers spawned by a lead (any runtime). They live for one run and then disappear;
-- the lead gets the compact result, the full log stays on disk for on-demand detail.
CREATE TABLE workers (
  id           bigserial PRIMARY KEY,
  project_id   text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  lead_id      bigint REFERENCES agents(id) ON DELETE SET NULL,   -- null: spawned by the coordinator (review)
  purpose      text NOT NULL DEFAULT 'task' CHECK (purpose IN ('task', 'review')),
  runtime      text NOT NULL,
  model        text,
  effort       text,
  title        text NOT NULL,
  spec         jsonb NOT NULL,      -- brief, context pack, acceptance, return spec, write access
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'killed')),
  branch       text,
  worktree     text,
  result       jsonb,               -- the compact result handed to the lead
  error        text,
  log_path     text,
  cost_usd     numeric(10, 4),
  input_tokens bigint,
  output_tokens bigint,
  task_id      bigint REFERENCES tasks(id),
  decision_id  bigint REFERENCES decisions(id),   -- review workers: the deploy card they review
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
CREATE INDEX workers_queued ON workers (created_at) WHERE status = 'queued';
