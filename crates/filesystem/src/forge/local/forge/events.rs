//! Share one event stream per open GitHub pull. Notifications carry
//! invalidations only. The gh CLI owns credentials, subscriptions and reconnects.
use std::collections::{BTreeMap, VecDeque};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::forge::ports::GithubNotify;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Semaphore, watch};
use tokio::time::{Instant, sleep_until};

const EVENTS: &str = concat!(
    "com.github.pull_request.review.submitted.v1,",
    "com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1,",
    "com.github.pull_request.head.changed.v1,com.github.pull_request.merge_conflict.v1,",
    "com.github.pull_request.check_suite.status.changed.v1"
);
const HOLD: Duration = Duration::from_secs(30);
const MAX_HANDSHAKES: usize = 3;
const ATTACH_TIMEOUT: Duration = Duration::from_secs(30);
const RENEW: Duration = Duration::from_hours(24);
const RETRY_DELAY: Duration = Duration::from_secs(180);

/// Limit concurrent CLI handshakes, never the number of attached PRs.
struct ListenerStarts {
    handshakes: Semaphore,
    unsupported: AtomicBool,
    retry_at: Mutex<Option<Instant>>,
}

impl Default for ListenerStarts {
    fn default() -> Self {
        Self {
            handshakes: Semaphore::new(MAX_HANDSHAKES),
            unsupported: AtomicBool::default(),
            retry_at: Mutex::default(),
        }
    }
}

impl ListenerStarts {
    fn available(&self) -> bool {
        !self.unsupported.load(Ordering::Relaxed)
            && self
                .retry_at
                .lock()
                .is_ok_and(|at| at.is_none_or(|at| Instant::now() >= at))
    }

    fn rejected(&self, message: &str) -> bool {
        if message.contains(r#"unknown command "event""#)
            || message.contains(r#"unknown command "listen""#)
            || message.contains("unknown flag: --follow")
        {
            self.unsupported.store(true, Ordering::Relaxed);
            return true;
        }
        // gh can report an ambiguous 422. Give the account time to recover without
        // deleting subscriptions or interrupting any listeners already attached.
        let text = message.to_ascii_lowercase();
        if text.contains("subscription limit exceeded")
            || text.contains("subscription limit may have been reached")
        {
            if let Ok(mut at) = self.retry_at.lock() {
                *at = Some(Instant::now() + RETRY_DELAY);
            }
            return true;
        }
        false
    }
}

#[derive(Clone, Default)]
pub(super) struct Streams {
    active: Arc<Mutex<BTreeMap<String, Stream>>>,
    starts: Arc<ListenerStarts>,
}
impl std::fmt::Debug for Streams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Streams")
    }
}
type Clients = Arc<Subscribers>;
struct Subscribers {
    viewers: Mutex<BTreeMap<String, (Instant, GithubNotify)>>,
    changes: watch::Sender<std::time::Instant>,
}

impl Default for Subscribers {
    fn default() -> Self {
        Self {
            viewers: Mutex::default(),
            changes: watch::Sender::new(std::time::Instant::now()),
        }
    }
}

impl Subscribers {
    fn viewer_expiry(&self) -> Option<Instant> {
        let mut viewers = self.viewers.lock().ok()?;
        viewers.retain(|_, (expires, _)| *expires > Instant::now());
        viewers.values().map(|(expires, _)| *expires).min()
    }
}

struct Stream {
    clients: Clients,
    worker: tokio::task::JoinHandle<()>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

impl Streams {
    pub(super) fn unsupported(&self) -> bool {
        self.starts.unsupported.load(Ordering::Relaxed)
    }
    pub(super) fn watch(
        &self,
        executable: &Path,
        url: &str,
        key: &str,
        notify: GithubNotify,
    ) -> bool {
        self.subscribe(executable, url, |clients| {
            let mut viewers = clients.viewers.lock().ok()?;
            if viewers.len() >= 64 && !viewers.contains_key(key) {
                return None;
            }
            viewers.insert(key.to_owned(), (Instant::now() + HOLD, notify));
            Some(())
        })
        .is_some()
    }

    /// Keep the shared listener alive while at least one checkout holds a receiver.
    pub(super) fn follow(
        &self,
        executable: &Path,
        url: &str,
        number: u64,
    ) -> Option<watch::Receiver<std::time::Instant>> {
        let path = url.strip_prefix("https://github.com/")?;
        let repo = path.strip_suffix(&format!("/pull/{number}"))?;
        let (owner, name) = repo.split_once('/')?;
        if number == 0
            || ![owner, name].into_iter().all(|part| {
                !matches!(part, "" | "." | "..")
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
            })
        {
            return None;
        }
        self.subscribe(executable, url, |clients| Some(clients.changes.subscribe()))
    }

    fn subscribe<T>(
        &self,
        executable: &Path,
        url: &str,
        attach: impl FnOnce(&Subscribers) -> Option<T>,
    ) -> Option<T> {
        if self.unsupported() {
            return None;
        }
        let mut entries = self.active.lock().ok()?;
        if let Some(stream) = entries
            .get(url)
            .filter(|stream| !stream.worker.is_finished())
        {
            return attach(&stream.clients);
        }
        if !self.starts.available() {
            return None;
        }
        let runtime = tokio::runtime::Handle::try_current().ok()?;
        let clients = Clients::default();
        let subscription = attach(&clients)?;
        let active = Arc::downgrade(&self.active);
        let starts = self.starts.clone();
        let executable = executable.to_owned();
        let resource = url.to_owned();
        let subscribers = clients.clone();
        let worker = runtime.spawn(async move {
            listen(&executable, &resource, &subscribers, &starts).await;
            // Drop the notification senders as soon as this listener stops.
            if let Some(active) = active.upgrade()
                && let Ok(mut entries) = active.lock()
            {
                entries.remove(&resource);
            }
        });
        entries.insert(url.to_owned(), Stream { clients, worker });
        Some(subscription)
    }
}

#[derive(Default)]
struct Batch {
    connected: bool,
    dirty: u8,
    deliver: Option<Instant>,
    recent: VecDeque<String>,
}
impl Batch {
    fn mark(&mut self, bits: u8) {
        self.dirty |= bits;
        self.deliver
            .get_or_insert_with(|| Instant::now() + Duration::from_secs(1));
    }
    fn event(&mut self, line: &str) {
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else {
            return;
        };
        let Some(kind) = event["type"]
            .as_str()
            .filter(|s| EVENTS.split(',').any(|k| k == *s))
        else {
            return;
        };
        self.connected = true;
        if let Some(id) = event["id"].as_str() {
            if self.recent.iter().any(|v| v == id) {
                return;
            }
            if self.recent.len() == 128 {
                self.recent.pop_front();
            }
            self.recent.push_back(id.to_owned());
        }
        // Details + list (1), conversation + policy (2).
        self.mark(if kind.contains(".comment.") { 2 } else { 3 });
    }
    fn status(&mut self, line: &str) {
        let text = line.to_ascii_lowercase();
        // Errors such as "cannot listen" must not reset the failure streak.
        if [
            "listening for events",
            "connected",
            "attached to",
            "subscribed to",
            "streaming events",
        ]
        .iter()
        .any(|prefix| text.trim_start().starts_with(prefix))
        {
            self.connected = true;
            self.mark(3);
        }
    }
    fn emit(&mut self, clients: &Clients) {
        if self.dirty & 1 != 0 {
            clients.changes.send_replace(std::time::Instant::now());
        }
        if let Ok(viewers) = clients.viewers.lock() {
            for (expires, notify) in viewers.values() {
                if *expires > Instant::now() {
                    notify(self.dirty);
                }
            }
        }
        self.deliver = None;
        self.dirty = 0;
    }
}

fn lease(clients: &Clients) -> Option<Instant> {
    clients
        .viewer_expiry()
        .or_else(|| (!clients.changes.is_closed()).then(|| Instant::now() + HOLD))
}

#[derive(Default)]
struct Backoff {
    failures: u8,
}

impl Backoff {
    fn next(&mut self, connected: bool, elapsed: Duration) -> Duration {
        self.failures = if connected || elapsed >= HOLD {
            0
        } else {
            self.failures.saturating_add(1)
        };
        Duration::from_secs(match self.failures {
            0 | 1 => 2,
            2 => 4,
            3 => 8,
            4 => 12,
            _ => RETRY_DELAY.as_secs(),
        })
    }
}

async fn listen(executable: &Path, url: &str, clients: &Clients, starts: &ListenerStarts) {
    let mut retry = Backoff::default();
    let mut batch = Batch::default();
    while lease(clients).is_some() && starts.available() {
        batch.connected = false;
        let started = Instant::now();
        session(executable, url, clients, starts, &mut batch).await;
        if batch.dirty != 0 {
            batch.emit(clients);
        }
        if !starts.available() {
            return;
        }
        let resume = Instant::now() + retry.next(batch.connected, started.elapsed());
        while Instant::now() < resume {
            let Some(expiry) = lease(clients) else {
                return;
            };
            sleep_until(resume.min(expiry)).await;
        }
    }
}

async fn session(
    executable: &Path,
    url: &str,
    clients: &Clients,
    starts: &ListenerStarts,
    batch: &mut Batch,
) {
    let Ok(permit) = starts.handshakes.acquire().await else {
        return;
    };
    // The viewer may have left or another PR hit the account limit while we waited.
    if !starts.available() || lease(clients).is_none() {
        return;
    }
    let mut handshake = Some(permit);
    let deadline = Instant::now() + ATTACH_TIMEOUT;
    let Ok(mut child) = Command::new(executable)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_HOST", "github.com")
        .env_remove("GH_REPO")
        .args([
            "event",
            "listen",
            "--follow",
            "--resource",
            url,
            "--event",
            EVENTS,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
    else {
        return;
    };
    let (Some(stdout), Some(stderr)) = (child.stdout.take(), child.stderr.take()) else {
        return;
    };
    let mut events = BufReader::new(stdout).lines();
    let mut status = BufReader::new(stderr).lines();
    let renew = Instant::now() + RENEW;
    loop {
        if batch.connected {
            handshake.take();
        }
        let Some(expiry) = lease(clients) else {
            return;
        };
        tokio::select! {
            biased;
            () = clients.changes.closed(), if !clients.changes.is_closed() => {},
            () = sleep_until(expiry) => {},
            () = sleep_until(deadline), if handshake.is_some() => break,
            () = sleep_until(renew) => break,
            () = sleep_until(batch.deliver.unwrap_or(renew)), if batch.deliver.is_some() => {
                batch.emit(clients);
            },
            line = status.next_line() => {
                let Ok(Some(text)) = line else { break };
                if starts.rejected(&text) {
                    return;
                }
                batch.status(&text);
            },
            line = events.next_line() => {
                let Ok(Some(text)) = line else { break };
                batch.event(&text);
            },
        }
    }
    let _ = child.kill().await;
}

#[cfg(all(test, unix))]
mod tests;
