-- Reminders for CEO cards left unanswered, and a log of every push sent to the CEO's phone.
ALTER TABLE decisions ADD COLUMN reminded_at timestamptz;
ALTER TABLE decisions ADD COLUMN reminders int NOT NULL DEFAULT 0;

CREATE TABLE notifications (
  id        bigserial PRIMARY KEY,
  kind      text NOT NULL,          -- 'reminder', 'alert', 'test'
  key       text,                   -- dedupe key, e.g. 'agent-error:12'
  title     text NOT NULL,
  body      text NOT NULL,
  ok        boolean NOT NULL,
  error     text,
  sent_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_key ON notifications (key, sent_at DESC);
