-- Core state of the coordinator. Everything an agent knows about the org lives here,
-- so any agent can be restarted (or have its session rotated) without losing work.

CREATE TABLE projects (
  id            text PRIMARY KEY,               -- e.g. 'my-app'
  name          text NOT NULL,
  repo_url      text NOT NULL,
  goal          text NOT NULL DEFAULT '',
  paused        boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agents (
  id                bigserial PRIMARY KEY,
  project_id        text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role              text NOT NULL CHECK (role IN ('director', 'lead')),
  name              text NOT NULL,                -- 'director', 'web', ...
  title             text NOT NULL DEFAULT '',     -- human label, e.g. '看板与助手主任'
  runtime           text NOT NULL DEFAULT 'claude',
  model             text,
  token             text NOT NULL UNIQUE,         -- identifies the agent on the MCP endpoint
  session_id        text,                         -- runtime session to resume
  status            text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'disabled')),
  wake_requested_at timestamptz,                  -- set when something needs this agent's attention
  wake_reasons      text[] NOT NULL DEFAULT '{}',
  last_run_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE tasks (
  id              bigserial PRIMARY KEY,
  project_id      text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_task_id  bigint REFERENCES tasks(id),
  owner_agent_id  bigint REFERENCES agents(id),   -- null = owned by the CEO
  created_by      bigint REFERENCES agents(id),
  title           text NOT NULL,
  brief           text NOT NULL DEFAULT '',
  acceptance      text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'todo'
                    CHECK (status IN ('todo', 'doing', 'review', 'blocked', 'done', 'cancelled')),
  progress_pct    int NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  last_note       text NOT NULL DEFAULT '',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_agent  bigint REFERENCES agents(id),        -- null = CEO / coordinator
  to_agent    bigint NOT NULL REFERENCES agents(id),
  kind        text NOT NULL CHECK (kind IN ('assign', 'report', 'question', 'answer', 'note', 'system')),
  task_id     bigint REFERENCES tasks(id),
  body        text NOT NULL,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_unread ON messages (to_agent) WHERE read_at IS NULL;

-- A decision card. `level` is who has to answer it: the director (raised by a lead)
-- or the CEO (raised or escalated by the director).
CREATE TABLE decisions (
  id                bigserial PRIMARY KEY,
  project_id        text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  raised_by         bigint NOT NULL REFERENCES agents(id),
  level             text NOT NULL CHECK (level IN ('director', 'ceo')),
  kind              text NOT NULL CHECK (kind IN ('choice', 'open', 'deploy')),
  title             text NOT NULL,
  context           text NOT NULL,
  card              jsonb NOT NULL,                -- questions/options, validated in src/decisions.ts
  action            jsonb,                         -- what the coordinator does on approval (deploy cards)
  task_id           bigint REFERENCES tasks(id),
  status            text NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'answered', 'defaulted', 'rework', 'withdrawn')),
  default_deadline  timestamptz,
  answer            jsonb,
  answered_by       text,                          -- 'ceo' or 'director'
  answered_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX decisions_open ON decisions (project_id, level) WHERE status = 'open';

CREATE TABLE ideas (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  text        text NOT NULL,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'planned', 'merged', 'clarify', 'rejected', 'ceo')),
  note        text NOT NULL DEFAULT '',
  task_id     bigint REFERENCES tasks(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  triaged_at  timestamptz
);

CREATE TABLE briefings (
  id             bigserial PRIMARY KEY,
  project_id     text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  progress_md    text NOT NULL,
  open_question  text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- One invocation of an agent runtime (a "turn" of a long-lived agent).
CREATE TABLE runs (
  id            bigserial PRIMARY KEY,
  agent_id      bigint NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  reasons       text[] NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'error', 'killed')),
  session_id    text,
  result_text   text,
  error         text,
  input_tokens  bigint,
  output_tokens bigint,
  cost_usd      numeric(10, 4),
  log_path      text,
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);

-- Append-only audit trail of everything that happened (tool calls, state changes).
CREATE TABLE events (
  id          bigserial PRIMARY KEY,
  project_id  text REFERENCES projects(id) ON DELETE CASCADE,
  agent_id    bigint REFERENCES agents(id) ON DELETE SET NULL,
  type        text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}',
  ts          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_project_ts ON events (project_id, ts DESC);
