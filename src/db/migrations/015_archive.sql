-- A project that is put away: it keeps everything, nobody works on it, and it is out of the lists of what goes on.
ALTER TABLE projects ADD COLUMN archived_at timestamptz;
