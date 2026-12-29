-- The commit of the shared memory that is in the system prompt of the agent's last new session. The
-- next session keeps that text while the API's cache of it lasts and gets the changes separately.
ALTER TABLE agents ADD COLUMN memory_base text;
