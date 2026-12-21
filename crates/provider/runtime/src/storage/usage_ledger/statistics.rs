//! Agent-scoped reads of the retained ledger. Daily rows have no Agent identity.

use rusqlite::{Connection, TransactionBehavior, params};

use crate::ports::usage_ledger::{
    AgentStatistics, GenerationSample, StatisticsQuery, StatisticsScope,
};

/// Existing zero-valued counters have unknown provenance. Leave their flags null.
pub(super) const MIGRATION: &str = "
ALTER TABLE calls ADD COLUMN first_text_ms INTEGER;
CREATE INDEX calls_agent_time ON calls(agent_id, started_at DESC, call_id DESC);
ALTER TABLE requests ADD COLUMN input_known INTEGER;
ALTER TABLE requests ADD COLUMN output_known INTEGER;
ALTER TABLE requests ADD COLUMN read_known INTEGER;
ALTER TABLE requests ADD COLUMN write_known INTEGER;
ALTER TABLE requests ADD COLUMN duration_ms INTEGER;
ALTER TABLE requests ADD COLUMN first_token_ms INTEGER;
ALTER TABLE requests ADD COLUMN generated INTEGER;
ALTER TABLE requests ADD COLUMN generation_ms INTEGER;
ALTER TABLE requests ADD COLUMN content_only INTEGER;
";

/// Upgrade the open ledger `connection` without rebuilding counters or inventing timings.
/// # Errors
/// Propagates failure to apply the migration atomically.
pub(super) fn migrate(connection: &mut Connection) -> rusqlite::Result<()> {
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if transaction.pragma_query_value(None, "user_version", |row| row.get::<_, i32>(0))? == 1 {
        transaction.execute_batch(MIGRATION)?;
        transaction.pragma_update(None, "user_version", 2)?;
    }
    transaction.commit()
}

// Select calls before joining requests, so failed calls stay visible, child streams never
// contribute and a turn with many tool steps counts once. Keep known counters as a lower
// bound when coverage varies across requests. Legacy zeroes alone never imply coverage.
const READ: &str = "
WITH selected AS MATERIALIZED (
    SELECT call_id, started_at, ended_at, outcome, usage_status, first_text_ms
    FROM calls WHERE agent_id = ?1 AND started_at >= ?2 AND outcome != 'rejected'
        AND (?3 IS NULL OR call_id = ?3)
    ORDER BY started_at DESC, call_id DESC LIMIT ?4
), segments AS (
    SELECT r.*, r.rowid AS seq FROM selected c
    CROSS JOIN requests r ON r.call_id = c.call_id AND r.agent_id = ?1 AND r.parent IS NULL
)
SELECT (SELECT count(*) FROM selected) AS calls,
    (SELECT count(*) FROM selected WHERE outcome = 'running') > 0 AS running,
    (SELECT count(*) FROM selected WHERE usage_status IS NOT 'exact') > 0
      OR count(DISTINCT call_id) < (SELECT count(*) FROM selected)
      OR count(*) FILTER(WHERE coalesce(input_known, input > 0)) BETWEEN 1 AND count(*) - 1
      OR count(*) FILTER(WHERE coalesce(read_known, cache_read > 0)) BETWEEN 1 AND count(*) - 1
      OR count(*) FILTER(WHERE coalesce(write_known, cache_write > 0)) BETWEEN 1 AND count(*) - 1
      OR count(*) FILTER(WHERE coalesce(output_known, output > 0)) BETWEEN 1 AND count(*) - 1
      OR count(*) != count(*) FILTER(WHERE boundary = 'request' AND complete) AS partial,
    CASE WHEN count(*) > 0 AND min(boundary = 'request') THEN count(*) END AS requests,
    sum(input) FILTER(WHERE coalesce(input_known, input > 0)) AS inputs,
    sum(cache_read) FILTER(WHERE coalesce(read_known, cache_read > 0)) AS reads,
    sum(cache_write) FILTER(WHERE coalesce(write_known, cache_write > 0)) AS writes,
    sum(output) FILTER(WHERE coalesce(output_known, output > 0)) AS outputs,
    CASE WHEN count(cache_write_1h) = count(*) THEN sum(cache_write_1h) END AS writes_hour,
    (SELECT nullif(sum(r.input + r.cache_read + r.cache_write + r.output), 0)
        FROM selected c CROSS JOIN requests r
        ON r.call_id = c.call_id AND r.agent_id = ?1 AND r.parent IS NOT NULL) AS children,
    CASE WHEN count(reasoning) = count(*) THEN sum(reasoning) END AS thoughts,
    CASE WHEN count(cost_usd_reported) = count(*) THEN sum(cost_usd_reported) END AS cost,
    (SELECT call_id FROM selected LIMIT 1) AS turn,
    (SELECT ended_at - started_at FROM selected
        WHERE ended_at >= started_at AND outcome != 'interrupted' LIMIT 1) AS elapsed,
    (SELECT first_text_ms FROM selected LIMIT 1) AS first_text,
    (SELECT first_token_ms FROM segments ORDER BY seq LIMIT 1) AS first_token,
    CASE WHEN count(duration_ms) = count(*) THEN sum(duration_ms) END AS request_time,
    CASE WHEN min(content_only) = max(content_only) THEN sum(generated) END AS tokens,
    sum(generation_ms) AS generation_time, min(content_only) AS content, count(generated) AS samples
FROM segments";

/// Read `query` from `connection`, restricted to calls starting at or after `since`.
/// # Errors
/// Propagates SQLite errors, including malformed stored counters.
pub(super) fn read(
    connection: &Connection,
    query: &StatisticsQuery,
    since: i64,
) -> rusqlite::Result<AgentStatistics> {
    let latest = query.scope == StatisticsScope::Latest;
    let limit = if latest { 1 } else { -1 };
    connection.prepare_cached(READ)?.query_row(
        params![query.agent_id, since, query.turn_id, limit],
        |row| {
            let generation = match row.get::<_, Option<u64>>("tokens")? {
                Some(tokens) => Some(GenerationSample {
                    tokens,
                    elapsed_ms: row.get("generation_time")?,
                    content_only: row.get("content")?,
                    requests: row.get("samples")?,
                }),
                None => None,
            };
            Ok(AgentStatistics {
                since,
                turn_id: if latest { row.get("turn")? } else { None },
                running: row.get("running")?,
                calls: row.get("calls")?,
                partial: row.get("partial")?,
                requests: row.get("requests")?,
                input_tokens: row.get("inputs")?,
                cache_read_tokens: row.get("reads")?,
                cache_write_tokens: row.get("writes")?,
                cache_write_1h_tokens: row.get("writes_hour")?,
                child_tokens: row.get("children")?,
                output_tokens: row.get("outputs")?,
                reasoning_tokens: row.get("thoughts")?,
                reported_cost_usd: row.get("cost")?,
                duration_ms: if latest { row.get("elapsed")? } else { None },
                first_text_ms: if latest { row.get("first_text")? } else { None },
                first_token_ms: if latest {
                    row.get("first_token")?
                } else {
                    None
                },
                request_duration_ms: row.get("request_time")?,
                generation,
            })
        },
    )
}
