//! Bounded, concurrent stdin/stdout/stderr transport. Never retry an ambiguous submission.

use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;

use domain::agent_runtime::StoredAgentConfig;
use provider_native::process_group::{self, Signal};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc::Sender, oneshot};
use uuid::Uuid;

use crate::config;
use crate::events::{self, LOST, Stream, Update};
use crate::repositories::{self, Project};

pub(super) struct Run {
    pub(super) program: PathBuf,
    pub(super) project: Project,
    pub(super) workspace: Option<String>,
    pub(super) config: StoredAgentConfig,
    pub(super) turn: String,
    pub(super) thread: Option<Uuid>,
    pub(super) preparing: bool,
    pub(super) text: String,
    pub(super) images: Vec<String>,
}

impl Run {
    pub(super) async fn execute(mut self, tx: Sender<Update>, mut stop: oneshot::Receiver<()>) {
        let outcome = self.run(&tx, &mut stop).await;
        let terminal = match outcome {
            Ok(Some(answer)) => Update::Completed(answer),
            Ok(None) => Update::Cancelled,
            Err(error) => Update::Failed(error),
        };
        let _ = tx.send(terminal).await;
    }

    async fn run(
        &mut self,
        tx: &Sender<Update>,
        stop: &mut oneshot::Receiver<()>,
    ) -> Result<Option<String>, &'static str> {
        if self.thread.is_none() || self.preparing {
            let saved = config::environment(&self.config).is_some();
            let names = tokio::select! {
                _ = &mut *stop => return Ok(None),
                result = self.project.repositories(saved) => result?,
            };
            if !names.is_empty() {
                let list = names
                    .iter()
                    .map(String::as_str)
                    .collect::<Vec<_>>()
                    .join(", ");
                tx.send(events::message(
                    &self.turn,
                    "prepare",
                    json!({
                        "type":"notification", "level":"info",
                        "message":format!("Preparing repositories in Codex Cloud: {list}")
                    }),
                ))
                .await
                .map_err(|_| LOST)?;
                let prompt = repositories::prepare(&names);
                let Some((thread, reply)) = self.invoke(&prompt, true, tx, stop).await? else {
                    return Ok(None);
                };
                if !repositories::confirmed(&names, &reply) {
                    return Err(repositories::INCOMPLETE);
                }
                self.thread = Some(thread);
                tx.send(Update::Thread {
                    id: thread,
                    preparing: false,
                })
                .await
                .map_err(|_| LOST)?;
            }
        }
        Ok(self
            .invoke(&self.text, false, tx, stop)
            .await?
            .map(|(_, answer)| answer))
    }

    fn command(&self, preparing: bool) -> Command {
        let mut command = Command::new(&self.program);
        let mut cwd = &self.project.cwd;
        command.arg("exec");
        if self.thread.is_some() {
            command.arg("resume");
        }
        command.args(["--cloud", "--json"]);
        if self.thread.is_some() {
            command.arg("--skip-git-repo-check");
        } else {
            if let Some(environment) = config::environment(&self.config) {
                command.args(["--skip-git-repo-check", "--env", environment]);
            } else if let Some(first) = self.project.roots.first() {
                cwd = first;
            }
            if let Some(model) = config::model(&self.config) {
                command.args(["--model", model]);
            }
        }
        if let Some(level) = &self.config.thinking_option_id {
            command.arg("--effort").arg(level);
        }
        if !preparing {
            for source in &self.images {
                command.arg("--image").arg(source);
            }
        }
        command.arg("--");
        if let Some(id) = self.thread {
            command.arg(id.to_string());
        }
        command
            .arg("-")
            .current_dir(cwd)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        provider_native::workspace::export(&mut command, self.workspace.as_deref());
        #[cfg(unix)]
        command.process_group(0);
        command
    }

    async fn invoke(
        &self,
        text: &str,
        preparing: bool,
        tx: &Sender<Update>,
        stop: &mut oneshot::Receiver<()>,
    ) -> Result<Option<(Uuid, String)>, &'static str> {
        if stop.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
            return Ok(None);
        }
        let mut child = self
            .command(preparing)
            .spawn()
            .map_err(|_| "Unable to launch Codex CLI.")?;
        let group = Group(child.id());
        let stream = Stream {
            expected: self.thread,
            preparing,
            turn: &self.turn,
            tx,
        };
        let exchange = exchange(&mut child, text, stream);
        tokio::pin!(exchange);
        tokio::select! {
            biased;
            result = &mut exchange => result.map(Some),
            _ = stop => {
                group.interrupt();
                match tokio::time::timeout(Duration::from_secs(5), exchange).await {
                    Ok(Ok(reply)) => Ok(Some(reply)),
                    Ok(Err(_)) => Ok(None),
                    Err(_) => Err("Cloud interruption unconfirmed. Check the thread in Codex."),
                }
            }
        }
    }
}

struct Group(Option<u32>);

impl Group {
    fn interrupt(&self) {
        #[cfg(unix)]
        if let Some(pid) = self
            .0
            .and_then(|p| i32::try_from(p).ok())
            .filter(|p| *p > 0)
        {
            let _ = nix::sys::signal::killpg(
                nix::unistd::Pid::from_raw(pid),
                nix::sys::signal::Signal::SIGINT,
            );
        }
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        process_group::signal(self.0, Signal::Kill);
    }
}

async fn exchange(
    child: &mut Child,
    text: &str,
    stream: Stream<'_>,
) -> Result<(Uuid, String), &'static str> {
    let mut stdin = child.stdin.take().ok_or(LOST)?;
    let stdout = child.stdout.take().ok_or(LOST)?;
    let stderr = child.stderr.take().ok_or(LOST)?;
    let write = async move {
        stdin.write_all(text.as_bytes()).await?;
        stdin.shutdown().await
    };
    let diagnostics = async move {
        let mut bytes = Vec::new();
        let mut input = stderr.take(32 * 1024);
        input.read_to_end(&mut bytes).await?;
        tokio::io::copy(&mut input.into_inner(), &mut tokio::io::sink()).await?;
        Ok::<_, std::io::Error>(events::classify(&String::from_utf8_lossy(&bytes)))
    };
    let (written, output, diagnostic, status) =
        tokio::join!(write, stream.read(stdout), diagnostics, child.wait());
    if !status.is_ok_and(|status| status.success()) || written.is_err() {
        return Err(diagnostic
            .ok()
            .flatten()
            .or_else(|| output.err())
            .unwrap_or(LOST));
    }
    output
}
