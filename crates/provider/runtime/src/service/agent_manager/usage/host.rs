//! Global host snapshots: readers share one bounded refresh, which outlives any of them.
use super::{
    AgentClient, AgentSessionError, COLLECTION_TIMEOUT, Instant, UsageCache, UsageIdentity, Value,
    failure, now_timestamp,
};
use std::sync::Arc;
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Debug)]
pub(super) struct Flight {
    generation: Uuid,
    lane: Arc<tokio::sync::Mutex<()>>,
    source: Option<UsageIdentity>,
    result: watch::Receiver<Option<Value>>,
}

/// When a refresh started and the provider activity its read can observe.
struct Attempt {
    at: String,
    activity: u64,
}

/// The native launch context whose identity and quota query must remain paired.
struct QueryContext {
    client: Arc<dyn AgentClient>,
    cwd: Option<String>,
}

impl QueryContext {
    async fn key(&self) -> Option<UsageIdentity> {
        match &self.cwd {
            Some(cwd) => self.client.usage_cache_key_in(cwd).await,
            None => self.client.usage_cache_key().await,
        }
    }

    async fn prepare(
        &self,
    ) -> Result<provider_core::ports::account_usage::PreparedUsage<'_>, AgentSessionError> {
        match &self.cwd {
            Some(cwd) => self.client.prepare_usage_in(cwd).await,
            None => self.client.prepare_usage().await,
        }
    }
}

impl UsageCache {
    /// Read a host snapshot or join a refresh; cheap credential checks precede cache reuse.
    pub(super) async fn host(
        &self,
        client: Arc<dyn AgentClient>,
        force: bool,
        started: Instant,
    ) -> Value {
        self.host_query(QueryContext { client, cwd: None }, force, started)
            .await
    }

    /// Share directory-scoped reads only when their native account identities match.
    pub(super) async fn host_in(&self, client: Arc<dyn AgentClient>, cwd: String) -> Value {
        self.host_query(
            QueryContext {
                client,
                cwd: Some(cwd),
            },
            false,
            Instant::now(),
        )
        .await
    }

    async fn host_query(&self, query: QueryContext, force: bool, started: Instant) -> Value {
        let provider = query.client.provider().to_owned();
        if self.tasks.is_closed() {
            return failure(&provider, AgentSessionError::Failed);
        }
        let deadline = started + COLLECTION_TIMEOUT;
        let Ok(source) = tokio::time::timeout_at(deadline, query.key()).await else {
            return failure(&provider, AgentSessionError::Failed);
        };
        if let Some(cached) = self.snapshot(&provider, source.as_ref(), force) {
            return cached;
        }
        let mut result = match self.refresh_host(query, source, deadline, force) {
            Ok(result) => result,
            Err(error) => return failure(&provider, error),
        };
        match result.wait_for(Option::is_some).await {
            Ok(value) => value
                .clone()
                .unwrap_or_else(|| failure(&provider, AgentSessionError::Failed)),
            Err(_) => failure(&provider, AgentSessionError::Failed),
        }
    }

    /// Stop admitting refreshes and wait for their bounded native operations to finish.
    /// # Errors
    /// Returns a poisoned coordination-lock failure.
    pub(super) async fn close(&self) -> Result<(), AgentSessionError> {
        {
            let _flights = self.flights.lock().map_err(|_| AgentSessionError::Failed)?;
            self.tasks.close();
        }
        self.tasks.wait().await;
        Ok(())
    }

    fn snapshot(
        &self,
        provider: &str,
        source: Option<&UsageIdentity>,
        force: bool,
    ) -> Option<Value> {
        let source = source?;
        let activity = self.activity_count(provider);
        let entries = self.entries.lock().ok()?;
        let entry = entries.get(provider)?;
        (entry.source.as_ref() == Some(source) && self.answers(entry, force, activity))
            .then(|| entry.value.clone())
    }

    fn commit_host(
        &self,
        provider: &str,
        source: Option<UsageIdentity>,
        report: (Option<UsageIdentity>, Value, bool),
        attempt: &Attempt,
    ) -> Value {
        let (identity, value, changed) = report;
        let Ok(mut entries) = self.entries.lock() else {
            return failure(provider, AgentSessionError::Failed);
        };
        let value = if changed {
            // Native labels may match across workspaces; history also belongs
            // to the verified local credential/config generation.
            let mut failures = 0;
            if let Some(entry) = entries.get(provider) {
                if entry.source == source {
                    failures = entry.failures;
                } else {
                    entries.remove(provider);
                }
            }
            let unknown = identity.is_none();
            let value = Self::put_locked(
                &mut entries,
                provider,
                identity.clone(),
                value,
                &attempt.at,
                attempt.activity,
            );
            // Verified local credentials also bound preparation failures. Keep
            // this snapshot separate from native-account success/history.
            if unknown && source.is_some() && value["status"] != "available" {
                if entries.len() >= 64 {
                    entries.pop_first();
                }
                entries.insert(
                    provider.to_owned(),
                    super::CachedUsage {
                        fetched: Instant::now(),
                        retry_until: super::retry_deadline(&value),
                        reset_at: None,
                        failures: if value["status"] == "error" {
                            failures + 1
                        } else {
                            0
                        },
                        activity: attempt.activity,
                        source: source.clone(),
                        identity: None,
                        value: value.clone(),
                        successful: None,
                    },
                );
            }
            value
        } else {
            value
        };
        if let Some(entry) = entries.get_mut(provider)
            && (changed || entry.identity == identity)
        {
            entry.source = source;
            if changed {
                // Activity during the read may be missing from its answer.
                entry.activity = attempt.activity;
            }
        }
        value
    }

    fn refresh_host(
        &self,
        query: QueryContext,
        source: Option<UsageIdentity>,
        deadline: Instant,
        force: bool,
    ) -> Result<watch::Receiver<Option<Value>>, AgentSessionError> {
        let provider = query.client.provider().to_owned();
        let mut flights = self.flights.lock().map_err(|_| AgentSessionError::Failed)?;
        if self.tasks.is_closed() {
            return Err(AgentSessionError::Failed);
        }
        if let Some(flight) = flights.get(&provider)
            && source.is_some()
            && flight.source == source
            && flight.result.borrow().is_none()
            && flight.result.has_changed().is_ok()
        {
            return Ok(flight.result.clone());
        }
        // Never coalesce unknown sources. Serialize preparation through polling so the
        // next request verifies its own native account without replacing a prepared transport.
        let lane = flights.get(&provider).map_or_else(
            || Arc::new(tokio::sync::Mutex::new(())),
            |flight| flight.lane.clone(),
        );
        let generation = Uuid::new_v4();
        let (sender, result) = watch::channel(None);
        flights.insert(
            provider.clone(),
            Flight {
                generation,
                lane: lane.clone(),
                source: source.clone(),
                result: result.clone(),
            },
        );
        let cache = self.clone();
        self.tasks.spawn(async move {
            let attempt = Attempt {
                at: now_timestamp(),
                activity: cache.activity_count(&provider),
            };
            let mut known_identity = cache.entries.lock().ok().and_then(|entries| {
                entries
                    .get(&provider)
                    .filter(|entry| source.is_some() && entry.source == source)
                    .and_then(|entry| entry.identity.clone())
            });
            let poll = async {
                let _lane = lane.lock().await;
                let _permit = cache
                    .budget
                    .acquire()
                    .await
                    .map_err(|_| AgentSessionError::Failed)?;
                let prepared = query.prepare().await?;
                // A changed local credential/config generation must collect again even
                // if native account labels match (for example another workspace).
                if source.is_none()
                    && cache.entries.lock().is_ok_and(|entries| {
                        entries
                            .get(&provider)
                            .is_some_and(|entry| entry.source == source)
                    })
                    && let Some(identity) = &prepared.identity
                    && let Some(value) = cache.get(&provider, identity, force)
                {
                    if query.key().await != source {
                        known_identity = None;
                        return Err(AgentSessionError::Failed);
                    }
                    return Ok((prepared.identity, value, false));
                }
                let identity = prepared.identity;
                known_identity.clone_from(&identity);
                let value = prepared
                    .report
                    .await
                    .unwrap_or_else(|error| failure(&provider, error));
                if query.key().await != source {
                    known_identity = None;
                    return Err(AgentSessionError::Failed);
                }
                Ok((identity, value, true))
            };
            let polled = tokio::time::timeout_at(deadline, poll).await;
            let (identity, value, changed) = match polled {
                Ok(Ok(report)) => report,
                Ok(Err(error)) => (known_identity, failure(&provider, error), true),
                Err(_) => (
                    known_identity,
                    failure(&provider, AgentSessionError::Failed),
                    true,
                ),
            };
            let value = if let Ok(flights) = cache.flights.lock() {
                if flights
                    .get(&provider)
                    .is_some_and(|flight| flight.generation == generation)
                {
                    cache.commit_host(&provider, source, (identity, value, changed), &attempt)
                } else {
                    failure(&provider, AgentSessionError::Failed)
                }
            } else {
                failure(&provider, AgentSessionError::Failed)
            };
            sender.send_replace(Some(value));
        });
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
