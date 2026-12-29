-- Proposal 002 (approved 2026-12-21): message priorities, session rotation by context size,
-- and the numbers to watch the effect.

-- urgent: wake now; normal: wake within a few minutes, batched; info: no wake, read at the next wake.
ALTER TABLE messages ADD COLUMN priority text NOT NULL DEFAULT 'urgent' CHECK (priority IN ('urgent', 'normal', 'info'));

-- null: keep the session; 'last': this is the session's last turn (write a full handoff); 'now': start fresh.
ALTER TABLE agents ADD COLUMN rotation text CHECK (rotation IN ('last', 'now'));

-- the largest context a single model call saw during the run
ALTER TABLE runs ADD COLUMN context_tokens bigint;
ALTER TABLE runs ADD COLUMN fresh_session boolean NOT NULL DEFAULT false;
