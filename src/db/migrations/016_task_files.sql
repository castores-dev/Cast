-- The file of a task (task-file.ts): what whoever takes it up has to know. What Cast can find out by itself is read
-- from Git, the logs and the tables each time somebody asks. Kept here are the agents' own words, and what one turn
-- has done, once it is over: logs and Git's memory of a branch do not last for ever.
CREATE TABLE task_judgements (
  id          bigserial PRIMARY KEY,
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id    bigint NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  run_id      bigint REFERENCES runs(id) ON DELETE SET NULL,
  runtime     text NOT NULL,                     -- the subscription it was written on
  tried       text NOT NULL DEFAULT '',          -- what did not work
  decided     text NOT NULL DEFAULT '',          -- why it is done this way
  next        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_judgements_task ON task_judgements (task_id, id DESC);

CREATE TABLE turn_facts (
  id          bigserial PRIMARY KEY,
  project_id  text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      bigint UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
  worker_id   bigint UNIQUE REFERENCES workers(id) ON DELETE CASCADE,
  facts       jsonb NOT NULL,                    -- its tasks, commits and test runs
  made_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(run_id, worker_id) = 1)
);

-- An agent may change its subscription: which one a turn ran on is only known when it starts.
ALTER TABLE runs ADD COLUMN runtime text;
