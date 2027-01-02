//! Bounded git and forge CLI invocations and the classification of their failures.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use super::{OUTPUT_LIMIT, PROGRESS_STDERR_LIMIT, STDERR_LIMIT, forge_error, io_error};
use crate::forge::ports::{ForgeFailureKind, ForgeRuntimeError};
use crate::support::process::{self, Bounds, RunError, StderrTap};

#[derive(Debug)]
pub(super) struct CommandOutput {
    pub(super) stdout: String,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum CommandFamily {
    Git,
    Forge,
}

pub(super) fn git_optional(
    cwd: &Path,
    arguments: &[&str],
    timeout: Duration,
) -> Result<Option<String>, ForgeRuntimeError> {
    let mut command = git_command(cwd, arguments);
    match run_command_with_codes(&mut command, timeout, CommandFamily::Git, &[0, 1, 128]) {
        Ok(output) if output.stdout.trim().is_empty() => Ok(None),
        Ok(output) => Ok(Some(output.stdout.trim().to_owned())),
        Err(error) => Err(error),
    }
}

pub(super) fn git_required(
    cwd: &Path,
    arguments: &[&str],
    timeout: Duration,
) -> Result<String, ForgeRuntimeError> {
    let mut command = git_command(cwd, arguments);
    run_command_with_codes(&mut command, timeout, CommandFamily::Git, &[0])
        .map(|output| output.stdout.trim_end().to_owned())
}

pub(super) fn git_command(cwd: &Path, arguments: &[&str]) -> Command {
    let mut command = process::git_command(cwd);
    command
        .arg("--no-optional-locks")
        .args(["-c", "core.fsmonitor=false"])
        // As in checkout reads, a Git directory found without a work tree is not a checkout.
        .args(["-c", "safe.bareRepository=explicit"])
        .args(["-c", "color.ui=false"])
        .args(arguments);
    command
}

pub(super) fn run_command(
    mut command: Command,
    timeout: Duration,
    family: CommandFamily,
) -> Result<CommandOutput, ForgeRuntimeError> {
    run_command_with_codes(&mut command, timeout, family, &[0])
}

pub(crate) fn run_bounded_command(
    command: Command,
    timeout: Duration,
    github_cli: bool,
) -> Result<String, ForgeRuntimeError> {
    let family = if github_cli {
        CommandFamily::Forge
    } else {
        CommandFamily::Git
    };
    run_command(command, timeout, family).map(|output| output.stdout)
}

/// Run a bounded command while forwarding its standard-error stream to `stderr_tap`.
///
/// The tap is used for machine-readable progress that the command only emits while it runs.
///
/// # Errors
/// Returns the same categorized failures as [`run_bounded_command`].
pub(crate) fn run_bounded_command_with_progress(
    mut command: Command,
    timeout: Duration,
    github_cli: bool,
    stderr_tap: &mut dyn FnMut(&[u8]),
) -> Result<String, ForgeRuntimeError> {
    let family = if github_cli {
        CommandFamily::Forge
    } else {
        CommandFamily::Git
    };
    run_command_with_codes_tapping(&mut command, timeout, family, &[0], Some(stderr_tap))
        .map(|output| output.stdout)
}

pub(super) fn run_command_with_codes(
    command: &mut Command,
    timeout: Duration,
    family: CommandFamily,
    accepted_codes: &[i32],
) -> Result<CommandOutput, ForgeRuntimeError> {
    run_command_with_codes_tapping(command, timeout, family, accepted_codes, None)
}

pub(super) fn run_command_with_codes_tapping(
    command: &mut Command,
    timeout: Duration,
    family: CommandFamily,
    accepted_codes: &[i32],
    stderr_tap: Option<StderrTap<'_>>,
) -> Result<CommandOutput, ForgeRuntimeError> {
    let bounds = Bounds {
        timeout,
        stdout_limit: OUTPUT_LIMIT,
        stderr_limit: if stderr_tap.is_some() {
            PROGRESS_STDERR_LIMIT
        } else {
            STDERR_LIMIT
        },
    };
    let output = process::run_bounded_tapping(command, bounds, None, stderr_tap).map_err(
        |error| match error {
            RunError::Spawn(error)
                if error.kind() == std::io::ErrorKind::NotFound
                    && matches!(family, CommandFamily::Forge) =>
            {
                forge_error(ForgeFailureKind::CliMissing, "Forge CLI is not installed")
            }
            RunError::Spawn(error) | RunError::Io(error) => io_error(&error),
            RunError::StdoutExceeded => forge_error(
                ForgeFailureKind::Unknown,
                "Forge command output exceeded the configured limit",
            ),
            RunError::TimedOut | RunError::StderrExceeded | RunError::Cancelled => {
                forge_error(ForgeFailureKind::Unknown, "Forge command timed out")
            }
        },
    )?;
    let code = output.code();
    if !accepted_codes.contains(&code) {
        let diagnostic = String::from_utf8_lossy(&output.stderr)
            .trim()
            .replace(['\r', '\n'], " ");
        let kind = classify_command_error(family, &diagnostic);
        return Err(forge_error(
            kind,
            if diagnostic.is_empty() {
                format!("Command failed with exit code {code}")
            } else {
                diagnostic
            },
        ));
    }
    Ok(CommandOutput {
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
    })
}

pub(super) fn classify_command_error(family: CommandFamily, message: &str) -> ForgeFailureKind {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not a git repository") {
        ForgeFailureKind::NotGitRepository
    } else if lower.contains("conflict") || lower.contains("unmerged") {
        ForgeFailureKind::MergeConflict
    } else if lower.contains("not logged")
        || lower.contains("authentication")
        || lower.contains("authenticate")
        || lower.contains("gh auth login")
        || lower.contains("glab auth login")
        || lower.contains("not logged in")
        || lower.contains("http 401")
        || lower.contains("bad credentials")
    {
        ForgeFailureKind::Unauthenticated
    } else if lower.contains("forbidden")
        || lower.contains("resource not accessible")
        || lower.contains("permission")
        || lower.contains("access denied")
        || lower.contains("http 403")
    {
        ForgeFailureKind::Forbidden
    } else if matches!(family, CommandFamily::Forge)
        && (lower.contains("no pull requests found")
            || lower.contains("pull request not found")
            || lower.contains("could not resolve to a pullrequest"))
    {
        ForgeFailureKind::NotFound
    } else {
        ForgeFailureKind::Unknown
    }
}
