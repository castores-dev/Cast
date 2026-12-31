-- The user's skills (skills.ts): instructions that agents of every command line tool may read when a task calls for them.
-- Cast keeps every version of them here; what lies in the workspaces is only a copy to read from.
CREATE TABLE skills (
  id          bigserial PRIMARY KEY,
  project_id  text REFERENCES projects(id) ON DELETE CASCADE, -- null: for all projects
  name        text NOT NULL,
  source      text NOT NULL DEFAULT '',          -- where it came from: a link or a folder
  version_id  bigint,                            -- the one in use
  enabled     boolean NOT NULL DEFAULT true,
  added_at    timestamptz NOT NULL DEFAULT now(),
  kept_at     timestamptz,                       -- the CEO wanted to keep it although it was suggested to remove it
  removed_at  timestamptz                        -- it can be brought back
);
CREATE UNIQUE INDEX skills_name ON skills (COALESCE(project_id, ''), name) WHERE removed_at IS NULL;

CREATE TABLE skill_versions (
  id          bigserial PRIMARY KEY,
  skill_id    bigint NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  hash        text NOT NULL,                     -- of all its files
  description text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX skill_versions_skill ON skill_versions (skill_id, id DESC);
ALTER TABLE skills ADD FOREIGN KEY (version_id) REFERENCES skill_versions(id);

CREATE TABLE skill_files (
  version_id  bigint NOT NULL REFERENCES skill_versions(id) ON DELETE CASCADE,
  path        text NOT NULL,
  data        bytea NOT NULL,
  PRIMARY KEY (version_id, path)
);

-- The turns in which an agent has opened a skill, as their logs show it.
CREATE TABLE skill_uses (
  id          bigserial PRIMARY KEY,
  skill_id    bigint NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      bigint REFERENCES runs(id) ON DELETE CASCADE,
  worker_id   bigint REFERENCES workers(id) ON DELETE CASCADE,
  runtime     text NOT NULL,
  model       text,                              -- null: the tool did not say
  at          timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(run_id, worker_id) = 1),
  UNIQUE (skill_id, run_id),
  UNIQUE (skill_id, worker_id)
);

-- Which turns there were, on which model, and which skills of its own the tool had in each (own-skills.ts). Empty: it
-- did not say.
CREATE TABLE skill_turns (
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      bigint UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  worker_id   bigint UNIQUE REFERENCES workers(id) ON DELETE CASCADE,
  runtime     text NOT NULL,
  model       text,
  names       text[] NOT NULL,
  at          timestamptz NOT NULL,
  CHECK (num_nonnulls(run_id, worker_id) = 1)
);
CREATE INDEX skill_turns_at ON skill_turns (at);

-- Whether a finished task is one that the skill is meant for: says which tasks a skill nobody has used yet can be tried on.
CREATE TABLE skill_fits (
  skill_id    bigint NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  fits        boolean NOT NULL,
  PRIMARY KEY (skill_id, task_id)
);

-- Whether a skill makes a difference (skill-trials.ts): finished tasks done again, with it and without it. It is about
-- one of the user's, or about one that a tool brings along, in one project.
CREATE TABLE skill_trials (
  id          bigserial PRIMARY KEY,
  skill_id    bigint REFERENCES skills(id) ON DELETE CASCADE,
  version_id  bigint REFERENCES skill_versions(id) ON DELETE CASCADE,
  vendor      text,
  name        text,
  project_id  text REFERENCES projects(id) ON DELETE CASCADE,
  runtime     text NOT NULL,
  model       text,
  reason      text NOT NULL CHECK (reason IN ('asked', 'new', 'new-model')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'failed', 'dropped')),
  tasks       jsonb NOT NULL,                    -- one entry a task: where it starts from, both runs and the verdict
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((num_nonnulls(skill_id, version_id) = 2 AND num_nonnulls(vendor, name, project_id) = 0)
      OR (num_nonnulls(skill_id, version_id) = 0 AND num_nonnulls(vendor, name, project_id) = 3))
);
CREATE UNIQUE INDEX skill_trials_open ON skill_trials (skill_id) WHERE status = 'open';
CREATE UNIQUE INDEX skill_trials_open_own ON skill_trials (project_id, vendor, name) WHERE status = 'open';

-- Which list of skills the session of an agent has been told about.
ALTER TABLE agents ADD COLUMN skills_rev text;

-- The skills that the command line tools bring along themselves (own-skills.ts). An agent has all of them, unless its
-- project does without one.
CREATE TABLE own_skills (
  vendor      text NOT NULL,                     -- of the tool
  name        text NOT NULL,                     -- as the tool calls it
  description text NOT NULL DEFAULT '',
  origin      text NOT NULL CHECK (origin IN ('vendor', 'account', 'user')),
  path        text,                              -- of its SKILL.md, if the tool says where it is
  tokens      integer,                           -- that naming it takes in every session, if the tool says so
  frees       integer,                           -- tokens that a session was seen to save without it; null: not measured
  first_seen  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vendor, name)
);
-- What each subscription had when it was looked at last.
CREATE TABLE own_skill_looks (
  subscription text PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  names        text[] NOT NULL
);
CREATE TABLE own_skill_uses (
  vendor      text NOT NULL,
  name        text NOT NULL,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      bigint REFERENCES runs(id) ON DELETE CASCADE,
  worker_id   bigint REFERENCES workers(id) ON DELETE CASCADE,
  runtime     text NOT NULL,
  model       text,
  at          timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(run_id, worker_id) = 1),
  UNIQUE (vendor, name, run_id),
  UNIQUE (vendor, name, worker_id)
);
-- What the user has said about one of them in one project; without a row it is on.
CREATE TABLE own_skill_choices (
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  vendor      text NOT NULL,
  name        text NOT NULL,
  off         boolean NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, vendor, name)
);
