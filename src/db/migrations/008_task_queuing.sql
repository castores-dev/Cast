-- 'queuing': the director has reviewed the work and it only waits its turn to go live.
-- 'review' now means the review itself is still to be done.
ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check
  CHECK (status IN ('todo', 'doing', 'review', 'queuing', 'blocked', 'done', 'cancelled'));
