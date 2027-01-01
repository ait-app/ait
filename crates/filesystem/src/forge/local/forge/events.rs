//! Share one event stream per open GitHub pull. Notifications carry
//! invalidations only. The gh CLI owns credentials, subscriptions and reconnects.
use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::forge::ports::GithubNotify;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::watch;
use tokio::time::{Instant, sleep_until};

const EVENTS: &str = concat!(
    "com.github.pull_request.review.submitted.v1,",
    "com.github.pull_request.comment.created.v1,com.github.pull_request.state.changed.v1,",
    "com.github.pull_request.head.changed.v1,com.github.pull_request.merge_conflict.v1,",
    "com.github.pull_request.check_suite.status.changed.v1"
);
const HOLD: Duration = Duration::from_secs(30);
const RENEW: Duration = Duration::from_hours(24);
const MAX_STREAMS: usize = 3;

#[derive(Clone, Default)]
pub(super) struct Streams(Arc<Mutex<BTreeMap<String, Stream>>>, Arc<AtomicBool>);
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
        self.1.load(Ordering::Relaxed)
    }
    pub(super) fn watch(
        &self,
        executable: &Path,
        url: &str,
        key: &str,
        notify: GithubNotify,
    ) -> bool {
        self.subscribe(executable, url, true, |clients| {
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
        self.subscribe(executable, url, false, |clients| {
            Some(clients.changes.subscribe())
        })
    }

    fn subscribe<T>(
        &self,
        executable: &Path,
        url: &str,
        foreground: bool,
        attach: impl FnOnce(&Subscribers) -> Option<T>,
    ) -> Option<T> {
        if self.unsupported() {
            return None;
        }
        let mut entries = self.0.lock().ok()?;
        entries.retain(|_, stream| !stream.worker.is_finished());
        if let Some(stream) = entries.get(url) {
            return attach(&stream.clients);
        }
        let runtime = tokio::runtime::Handle::try_current().ok()?;
        // Reuse dormant slots before displacing anyone still following a PR.
        if entries.len() >= MAX_STREAMS {
            entries.retain(|_, stream| lease(&stream.clients).is_some());
        }
        if entries.len() >= MAX_STREAMS {
            if !foreground {
                return None;
            }
            let replace = entries
                .iter()
                .find(|(_, stream)| stream.clients.viewer_expiry().is_none())?
                .0
                .clone();
            entries.remove(&replace);
        }
        let clients = Clients::default();
        let subscription = attach(&clients)?;
        let worker = runtime.spawn(listen(
            executable.to_owned(),
            url.to_owned(),
            clients.clone(),
            self.1.clone(),
        ));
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
            _ => 180,
        })
    }
}

async fn listen(executable: PathBuf, url: String, clients: Clients, unsupported: Arc<AtomicBool>) {
    let mut retry = Backoff::default();
    let mut batch = Batch::default();
    while lease(&clients).is_some() && !unsupported.load(Ordering::Relaxed) {
        batch.connected = false;
        let started = Instant::now();
        session(&executable, &url, &clients, &unsupported, &mut batch).await;
        if unsupported.load(Ordering::Relaxed) {
            return;
        }
        if batch.dirty != 0 {
            batch.emit(&clients);
        }
        let resume = Instant::now() + retry.next(batch.connected, started.elapsed());
        while Instant::now() < resume {
            let Some(expiry) = lease(&clients) else {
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
    unsupported: &AtomicBool,
    batch: &mut Batch,
) {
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
        let Some(expiry) = lease(clients) else {
            return;
        };
        tokio::select! {
            biased;
            () = clients.changes.closed(), if !clients.changes.is_closed() => {},
            () = sleep_until(expiry) => {},
            () = sleep_until(renew) => break,
            () = sleep_until(batch.deliver.unwrap_or(renew)), if batch.deliver.is_some() => {
                batch.emit(clients);
            },
            line = status.next_line() => {
                let Ok(Some(text)) = line else { break };
                if text.contains(r#"unknown command "event""#)
                    || text.contains(r#"unknown command "listen""#)
                    || text.contains("unknown flag: --follow")
                {
                    unsupported.store(true, Ordering::Relaxed);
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
