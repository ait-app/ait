//! One foreground Bash process group per approved invocation on a Unix daemon.
//! Commands have host permissions. The file tools' directory handle does not sandbox Bash.

use std::collections::VecDeque;
use std::io;
use std::os::unix::fs::PermissionsExt as _;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;
use std::time::Duration;

use pi_ai::JsonObject;
use pi_embedded::{EmbeddedTool, FnTool, ToolDeclaration, ToolEffect, ToolResult};
use provider_native::process_group::{self, Signal};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt as _;
use tokio::net::unix::pipe;
use tokio::process::{Child, Command};
use tokio_util::sync::CancellationToken;

use super::MAX_TEXT;

const MAX_SECONDS: u64 = 600;
const DEFAULT_SECONDS: u64 = 120;
const MAX_COMMAND: usize = 8192;

fn executable() -> Option<&'static Path> {
    ["/bin/bash", "/usr/bin/bash"]
        .into_iter()
        .map(Path::new)
        .find(|p| {
            p.metadata()
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
}

pub(super) fn tool(cwd: &Path) -> Option<Arc<dyn EmbeddedTool>> {
    let bash = executable()?;
    let cwd = cwd.to_owned();
    let declaration = ToolDeclaration {
        name: "bash".into(),
        description: "Run one reviewed, non-interactive Bash command on the host in the project root. Returns the last 32 KiB of combined output and exit code. Use file tools for file access.".into(),
        parameters: json!({
            "type":"object","additionalProperties":false,"required":["command"],
            "properties":{
                "command":{"type":"string","minLength":1,"maxLength":MAX_COMMAND},
                "timeout":{"type":"integer","minimum":1,"maximum":MAX_SECONDS,
                    "description":"Timeout in seconds (default 120)."}
            }
        }),
        capabilities: vec![],
        effect: ToolEffect::Mutation,
        approval: true,
    };
    Some(Arc::new(FnTool::new(declaration, move |args, context| {
        let cwd = cwd.clone();
        async move { Ok(run(bash, &cwd, &args, &context.cancel).await) }
    })))
}

fn arguments(args: &JsonObject) -> Option<(&str, Duration)> {
    let command = args.get("command")?.as_str()?;
    let seconds = args
        .get("timeout")
        .map_or(Some(DEFAULT_SECONDS), Value::as_u64)?;
    if command.trim().is_empty()
        || command.len() > MAX_COMMAND
        || !(1..=MAX_SECONDS).contains(&seconds)
        || command.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\t'))
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return None;
    }
    Some((command, Duration::from_secs(seconds)))
}

fn spawn(bash: &Path, cwd: &Path, script: &str) -> io::Result<(Child, pipe::Receiver)> {
    // A shared pipe preserves ordering and avoids deadlocks if one stream fills up.
    let (writer, reader) = pipe::pipe()?;
    let writer = writer.into_blocking_fd()?;
    let mut command = Command::new(bash);
    command
        .args(["--noprofile", "--norc", "-c", "--"])
        .arg(script)
        .current_dir(cwd)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer)
        .process_group(0)
        .kill_on_drop(true);
    // Never forward daemon credentials, startup scripts (BASH_ENV) or exported shell functions.
    for key in [
        "PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    Ok((command.spawn()?, reader))
}

struct ProcessGroup(Option<u32>);

impl Drop for ProcessGroup {
    fn drop(&mut self) {
        process_group::signal(self.0, Signal::Kill);
    }
}

#[derive(Default)]
struct Output {
    tail: VecDeque<u8>,
    truncated: bool,
}

impl Output {
    async fn drain(&mut self, mut reader: pipe::Receiver) -> io::Result<()> {
        let mut buffer = [0; 8192];
        loop {
            let count = reader.read(&mut buffer).await?;
            if count == 0 {
                return Ok(());
            }
            let overflow = (self.tail.len() + count).saturating_sub(MAX_TEXT);
            if overflow > 0 {
                self.truncated = true;
                self.tail.drain(..overflow);
            }
            self.tail.extend(&buffer[..count]);
        }
    }

    fn result(mut self, status: Option<ExitStatus>, reason: Option<&str>) -> ToolResult {
        let mut output = String::from_utf8_lossy(self.tail.make_contiguous()).into_owned();
        // Invalid UTF-8 can expand when decoded. Bound the decoded text as well.
        if output.len() > MAX_TEXT {
            output.drain(..output.ceil_char_boundary(output.len() - MAX_TEXT));
            self.truncated = true;
        }
        if self.truncated {
            output.insert_str(0, "[Earlier output truncated]\n");
        }
        if let Some(reason) = reason {
            if !output.is_empty() {
                output.push('\n');
            }
            output.push_str(reason);
        }
        let mut result = ToolResult::json(json!({
            "output":output,"exitCode":status.and_then(|s| s.code()),"truncated":self.truncated
        }));
        result.is_error = Some(!status.is_some_and(|s| s.success()));
        result
    }
}

async fn run(bash: &Path, cwd: &Path, args: &JsonObject, cancel: &CancellationToken) -> ToolResult {
    let Some((script, timeout)) = arguments(args) else {
        return ToolResult::failure("Invalid Bash command or timeout");
    };
    if cancel.is_cancelled() {
        return ToolResult::failure("Cancelled");
    }
    let Ok((mut child, reader)) = spawn(bash, cwd, script) else {
        return ToolResult::failure("Cannot start Bash in the project");
    };
    let group = ProcessGroup(child.id());
    let mut output = Output::default();
    let reason = tokio::select! {
        biased;
        () = cancel.cancelled() => "Command cancelled",
        () = tokio::time::sleep(timeout) => "Command timed out",
        result = async {
            // Stop background children when the shell exits, even if they still hold the pipe.
            // Dropping this future also drops the group on timeout, cancellation or shutdown.
            let wait = async {
                let status = child.wait().await;
                drop(group);
                status
            };
            tokio::try_join!(wait, output.drain(reader))
        } => match result {
            Ok((status, ())) => return output.result(Some(status), None),
            Err(_) => "Cannot read Bash result",
        }
    };
    let _ = child.kill().await;
    output.result(None, Some(reason))
}

#[cfg(test)]
mod tests;
