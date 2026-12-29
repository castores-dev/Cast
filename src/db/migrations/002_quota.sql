-- Latest known subscription usage per runtime (one subscription per runtime for now).
-- Fed by the rate-limit events agents' runs emit, and by probes while the limit is hit.
CREATE TABLE runtime_quota (
  runtime              text PRIMARY KEY,
  limited              boolean NOT NULL DEFAULT false,  -- runs are refused right now
  limited_since        timestamptz,
  five_hour_util       real,
  five_hour_resets_at  timestamptz,
  seven_day_util       real,
  seven_day_resets_at  timestamptz,
  next_probe_at        timestamptz,
  last_probe_at        timestamptz,
  last_probe_error     text,
  observed_at          timestamptz NOT NULL DEFAULT now(),
  raw                  jsonb
);
