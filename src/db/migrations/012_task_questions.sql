-- Proposal 004, step 2: whoever hands out a task can ask questions that have to be answered with it.
ALTER TABLE tasks ADD COLUMN questions jsonb NOT NULL DEFAULT '[]';
