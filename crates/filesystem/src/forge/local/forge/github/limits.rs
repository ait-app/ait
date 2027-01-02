//! One shared pause and prefetch policy for CLI reads and API response headers.
use super::{ForgeFailureKind, Result, Value, forge_error};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

/// Shared by background and foreground clones. Stored timestamps use GitHub's Unix seconds.
#[derive(Debug, Default, Clone)]
pub(in super::super) struct Limits {
    blocked: Arc<Mutex<BTreeMap<String, i64>>>,
    budget: Arc<Mutex<Option<(String, i64, bool)>>>,
}

impl Limits {
    pub(in super::super) fn check(&self, host: &str) -> Result<()> {
        if let Some(reset) = self.blocked.lock().ok().and_then(|m| m.get(host).copied())
            && reset > chrono::Utc::now().timestamp()
        {
            return Err(forge_error(
                ForgeFailureKind::Unknown,
                format!("GitHub rate limit until {reset}"),
            ));
        }
        Ok(())
    }
    pub(in super::super) fn check_login(&self, login: &str) -> Result<()> {
        self.check(&format!("github.com/{login}"))
    }

    pub(super) fn allow(&self, login: &str) -> Option<bool> {
        if self.check_login(login).is_err() {
            return Some(false);
        }
        let guard = self.budget.lock().ok()?;
        let (owner, expires, allow) = guard.as_ref()?;
        (login == owner && *expires > chrono::Utc::now().timestamp()).then_some(*allow)
    }

    pub(in super::super) fn pause(&self, login: &str, until: Option<i64>) {
        if let Ok(mut map) = self.blocked.lock() {
            let now = chrono::Utc::now().timestamp();
            map.retain(|_, reset| *reset > now);
            let entry = map.entry(format!("github.com/{login}")).or_insert(now);
            *entry = until.map_or_else(
                || if *entry > now { *entry } else { now + 60 },
                |t| (*entry).max(t),
            );
        }
    }

    /// Update prefetch and pause decisions from API responses, never from blob storage.
    pub(in super::super) fn observe(
        &self,
        login: &str,
        status: http::StatusCode,
        headers: &http::HeaderMap,
    ) {
        let get = |key: &str| headers.get(key)?.to_str().ok();
        let number = |key: &str| get(key)?.parse::<i64>().ok();
        let now = chrono::Utc::now().timestamp();
        let remaining = number("x-ratelimit-remaining");
        let reset = number("x-ratelimit-reset").filter(|t| *t > now);
        let retry = number("retry-after")
            .map(|sec| now.saturating_add(sec.max(1)))
            .or_else(|| {
                chrono::DateTime::parse_from_rfc2822(get("retry-after")?)
                    .ok()
                    .map(|d| d.timestamp())
            });
        if retry.is_some() || status == http::StatusCode::TOO_MANY_REQUESTS || remaining == Some(0)
        {
            let until = retry
                .into_iter()
                .chain(reset.filter(|_| remaining == Some(0)))
                .max()
                .unwrap_or(now + 60);
            self.pause(login, Some(until));
        }
        if get("x-ratelimit-resource") == Some("graphql")
            && let (Some(left), Some(total)) = (remaining, number("x-ratelimit-limit"))
            && let Ok(mut budget) = self.budget.lock()
        {
            *budget = Some((
                login.to_owned(),
                reset.unwrap_or(now + 60).min(now + 60),
                total > 0 && left.saturating_mul(5) >= total,
            ));
        }
    }

    pub(super) fn record(&self, host: &str, resources: &Value, fallback: bool) {
        let now = chrono::Utc::now().timestamp();
        let reset = ["core", "graphql", "search"]
            .iter()
            .filter_map(|key| {
                let limit = &resources[*key];
                if limit["remaining"] == 0 {
                    limit["reset"].as_i64().filter(|t| *t > now)
                } else {
                    None
                }
            })
            .max()
            .or_else(|| fallback.then_some(now + 60));
        if let Ok(mut map) = self.blocked.lock() {
            if let Some(reset) = reset {
                map.insert(host.to_owned(), reset);
            } else if !resources.is_null() {
                map.remove(host);
            }
        }
    }
}
