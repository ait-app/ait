//! Only gh owns credential rotation. Waiting for its output is independent of request lifetime.
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use secrecy::SecretString;
use tokio::sync::{Mutex, OnceCell, oneshot};
use tokio::time::{Instant, timeout};

use super::super::{CommandFamily, READ_TIMEOUT, run_command};

/// Whether gh may use credentials that differ from the configured account.
pub(super) fn environment_override() -> bool {
    [
        "GH_TOKEN",
        "GITHUB_TOKEN",
        "GH_ENTERPRISE_TOKEN",
        "GITHUB_ENTERPRISE_TOKEN",
    ]
    .iter()
    .any(|name| std::env::var_os(name).is_some())
}

/// The same account lookup supplies both the disk scope and the explicit gh user.
pub(in super::super) fn login(executable: &Path, cwd: &Path, host: &str) -> Option<String> {
    if environment_override() {
        return None;
    }
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .args(["config", "get", "user", "--host", host]);
    let output = run_command(command, READ_TIMEOUT, CommandFamily::Forge)
        .ok()?
        .stdout;
    let name = output.trim();
    (!name.is_empty() && !name.contains(char::is_whitespace)).then(|| name.to_owned())
}

fn rotate(executable: &Path, login: &str) -> Option<SecretString> {
    let mut command = Command::new(executable);
    command
        .args(["auth", "token", "--hostname", "github.com", "--user", login])
        .env("GH_PROMPT_DISABLED", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    // Never register this process in an RPC cancellation / process-tree cleanup group.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0000_0200 | 0x0800_0000); // new process group, no console
    }
    let output = command.output().ok()?;
    let mut text = String::from_utf8(output.stdout).ok()?;
    text.truncate(text.trim_end().len());
    let valid = output.status.success() && !text.is_empty() && !text.contains(char::is_whitespace);
    valid.then_some(SecretString::from(text))
}

const LIFE: Duration = Duration::from_secs(60);
const WAIT: Duration = Duration::from_millis(800);
type Token = Arc<SecretString>;
type Flight = Arc<OnceCell<Option<(Instant, Token)>>>;

/// A timed-out caller leaves the rotation running for the next read.
#[derive(Debug, thiserror::Error)]
pub(super) enum TokenError {
    #[error("GitHub credential rotation is still running")]
    Pending,
    #[error("GitHub credential unavailable")]
    Missing,
}

#[derive(Default)]
pub(super) struct Credentials {
    slot: Mutex<Option<(String, Flight)>>,
    rotation: Mutex<()>,
}

impl Credentials {
    /// A late 401 must not invalidate a different caller's replacement.
    pub(super) async fn reject(&self, token: &Token) {
        let mut slot = self.slot.lock().await;
        if slot
            .as_ref()
            .and_then(|(_, cell)| cell.get()?.as_ref())
            .is_some_and(|(_, held)| Arc::ptr_eq(token, held))
        {
            *slot = None;
        }
    }

    /// Timeout detaches the wait only. Report a failed rotation to the pool even
    /// when every reader has already timed out and fallen back to the CLI.
    pub(super) async fn get(
        self: &Arc<Self>,
        executable: PathBuf,
        login: String,
        failed: impl FnOnce(&str) + Send + 'static,
    ) -> Result<Token, TokenError> {
        let mut slot = self.slot.lock().await;
        let reusable = slot.as_ref().is_some_and(|(user, cell)| {
            user == &login
                && cell.get().is_none_or(|v| {
                    v.as_ref()
                        .is_some_and(|(expires, _)| *expires > Instant::now())
                })
        });
        if !reusable {
            *slot = Some((login.clone(), Arc::default()));
        }
        let cell = slot.as_ref().ok_or(TokenError::Missing)?.1.clone();
        drop(slot);
        if let Some(value) = cell.get() {
            return value
                .as_ref()
                .map(|(_, t)| t.clone())
                .ok_or(TokenError::Missing);
        }
        let owner = Arc::downgrade(self);
        let task = tokio::spawn(async move {
            let value = cell
                .get_or_init(|| async {
                    // An account change can replace a pending flight. Never rotate two accounts
                    // simultaneously or run queued work for a login that has since changed.
                    let credentials = owner.upgrade()?;
                    let _guard = credentials.rotation.lock().await;
                    if !credentials
                        .slot
                        .lock()
                        .await
                        .as_ref()
                        .is_some_and(|(_, active)| Arc::ptr_eq(active, &cell))
                    {
                        return None;
                    }
                    let (tx, rx) = oneshot::channel();
                    std::thread::Builder::new()
                        .name("github-credential".into())
                        .spawn(move || {
                            let token = rotate(&executable, &login);
                            let _ = tx.send((login, token));
                        })
                        .ok()?;
                    let (login, token) = rx.await.ok()?;
                    let Some(token) = token else {
                        failed(&login);
                        return None;
                    };
                    let expires = Instant::now() + LIFE;
                    let weak = Arc::downgrade(&cell);
                    tokio::spawn(async move {
                        tokio::time::sleep_until(expires).await;
                        if let (Some(owner), Some(cell)) = (owner.upgrade(), weak.upgrade()) {
                            let mut slot = owner.slot.lock().await;
                            if slot
                                .as_ref()
                                .is_some_and(|(_, held)| Arc::ptr_eq(held, &cell))
                            {
                                *slot = None;
                            }
                        }
                    });
                    Some((expires, Arc::new(token)))
                })
                .await;
            value.as_ref().map(|(_, t)| t.clone())
        });
        timeout(WAIT, task)
            .await
            .map_err(|_| TokenError::Pending)?
            .map_err(|_| TokenError::Missing)?
            .ok_or(TokenError::Missing)
    }
}
