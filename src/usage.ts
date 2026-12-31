import type { Db } from './db/pool.ts';

// The numbers that show whether the team works economically: what the agents cost, how big their contexts are, how much
// chatter was held back, and the accuracy signals that must not get worse.
export async function usageReport(db: Db, projectId: string, days = 7): Promise<object> {
  const since = `now() - make_interval(days => ${Math.max(1, Math.min(90, Math.floor(days)))})`;
  const [agents, messages, refused, workers, accuracy] = await Promise.all([
    db.query(
      `SELECT a.name, a.title, count(r.id)::int AS runs, coalesce(sum(r.cost_usd), 0)::float AS cost,
              round(avg(r.context_tokens))::int AS avg_context, max(r.context_tokens)::int AS max_context,
              count(*) FILTER (WHERE r.fresh_session)::int AS fresh_sessions
       FROM agents a LEFT JOIN runs r ON r.agent_id = a.id AND r.started_at > ${since}
       WHERE a.project_id = $1 AND a.status <> 'disabled' GROUP BY a.id ORDER BY cost DESC`,
      [projectId],
    ),
    db.query(
      `SELECT priority, count(*)::int AS n FROM messages WHERE project_id = $1 AND created_at > ${since} GROUP BY priority`,
      [projectId],
    ),
    db.query(
      `SELECT count(*)::int AS n FROM events WHERE project_id = $1 AND ts > ${since}
         AND type = 'tool' AND payload->>'name' = 'send_message' AND payload->>'error' IS NOT NULL`,
      [projectId],
    ),
    db.query(
      `SELECT runtime, coalesce(model, '默认') AS model, count(*)::int AS n, coalesce(sum(cost_usd), 0)::float AS cost
       FROM workers WHERE project_id = $1 AND created_at > ${since} GROUP BY 1, 2 ORDER BY cost DESC`,
      [projectId],
    ),
    db.query(
      `SELECT
         (SELECT count(*)::int FROM decisions WHERE project_id = $1 AND status = 'rework' AND answered_at > ${since}) AS reworked,
         (SELECT count(*)::int FROM decisions WHERE project_id = $1 AND level = 'ceo' AND answered_at > ${since}) AS answered,
         (SELECT count(*)::int FROM workers WHERE project_id = $1 AND purpose = 'review' AND status = 'done'
            AND jsonb_array_length(coalesce(result->'must_fix', '[]')) > 0 AND finished_at > ${since}) AS reviews_with_issues,
         (SELECT count(*)::int FROM workers WHERE project_id = $1 AND purpose = 'review' AND status = 'done' AND result ? 'must_fix' AND finished_at > ${since}) AS reviews`,
      [projectId],
    ),
  ]);
  const byPriority = Object.fromEntries(messages.rows.map((r) => [r.priority, r.n]));
  return {
    days,
    agents: agents.rows,
    messages: { urgent: byPriority.urgent ?? 0, normal: byPriority.normal ?? 0, info: byPriority.info ?? 0, refused: refused.rows[0].n },
    workers: workers.rows,
    accuracy: accuracy.rows[0],
  };
}
