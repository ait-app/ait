//! Bounded Git invocations and the classification of their failures.

use std::path::Path;
use std::time::Duration;

use crate::git::ports::checkout::{CheckoutFailureKind, CheckoutRuntimeError};
use crate::support::process::{self, Bounds, RunError};

use super::{
    COMMIT_OUTPUT_LIMIT, OUTPUT_EXCEEDED, READ_TIMEOUT, SMALL_OUTPUT_LIMIT, STDERR_LIMIT,
    WRITE_TIMEOUT,
};

#[derive(Debug, Clone, Copy)]
pub(super) struct GitRunOptions {
    pub(super) timeout: Duration,
    pub(super) noninteractive: bool,
}

#[derive(Debug)]
pub(super) struct CommandOutput {
    pub(super) stdout: String,
    pub(super) exit_code: i32,
}

pub(super) fn git_optional(
    cwd: &Path,
    arguments: &[&str],
) -> Result<Option<String>, CheckoutRuntimeError> {
    match run_git(cwd, arguments, &[0, 1, 128], SMALL_OUTPUT_LIMIT) {
        Ok(output) if output.exit_code != 0 || output.stdout.trim().is_empty() => Ok(None),
        Ok(output) => Ok(Some(output.stdout.trim().to_owned())),
        Err(error) => Err(error),
    }
}

pub(super) fn git_required(
    cwd: &Path,
    arguments: &[&str],
    limit: u64,
) -> Result<String, CheckoutRuntimeError> {
    run_git(cwd, arguments, &[0], limit).map(|output| output.stdout.trim_end().to_owned())
}

pub(super) fn run_git(
    cwd: &Path,
    arguments: &[&str],
    accepted_exit_codes: &[i32],
    output_limit: u64,
) -> Result<CommandOutput, CheckoutRuntimeError> {
    run_git_with_timeout(
        cwd,
        arguments,
        accepted_exit_codes,
        output_limit,
        READ_TIMEOUT,
    )
}

pub(super) fn run_git_with_timeout(
    cwd: &Path,
    arguments: &[&str],
    accepted_exit_codes: &[i32],
    output_limit: u64,
    timeout: Duration,
) -> Result<CommandOutput, CheckoutRuntimeError> {
    run_git_with_interaction(
        cwd,
        arguments,
        accepted_exit_codes,
        output_limit,
        GitRunOptions {
            timeout,
            noninteractive: false,
        },
    )
}

pub(super) fn run_git_with_interaction(
    cwd: &Path,
    arguments: &[&str],
    accepted_exit_codes: &[i32],
    output_limit: u64,
    options: GitRunOptions,
) -> Result<CommandOutput, CheckoutRuntimeError> {
    let output = run_git_raw(
        cwd,
        GitInvocation {
            arguments,
            input: None,
            accepted_exit_codes,
            output_limit,
        },
        options,
    )?;
    Ok(CommandOutput {
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        exit_code: output.code(),
    })
}

/// One bounded Git command and the outcomes its caller accepts.
#[derive(Debug, Clone, Copy)]
pub(super) struct GitInvocation<'a> {
    pub(super) arguments: &'a [&'a str],
    /// Complete standard input; `None` gives the child null input.
    pub(super) input: Option<&'a [u8]>,
    pub(super) accepted_exit_codes: &'a [i32],
    pub(super) output_limit: u64,
}

/// Run Git and return its raw output, for callers that parse binary content.
pub(super) fn run_git_raw(
    cwd: &Path,
    invocation: GitInvocation<'_>,
    options: GitRunOptions,
) -> Result<process::Output, CheckoutRuntimeError> {
    let arguments = invocation.arguments;
    let mut command = process::git_command(cwd);
    command
        .arg("--no-optional-locks")
        .args(["-c", "core.fsmonitor=false"])
        // A Git directory that is only a directory of the tree, without a work tree's `.git`,
        // is not a checkout: its configuration could name any work tree and command.
        .args(["-c", "safe.bareRepository=explicit"])
        .args(["-c", "color.ui=false"])
        .args(["-c", "core.quotepath=false"])
        .args(["-c", "diff.noprefix=false"])
        .args(["-c", "diff.mnemonicPrefix=false"])
        // Paths stay relative to the top level, and changes outside `cwd` stay listed.
        .args(["-c", "diff.relative=false"])
        // An empty context line must keep its leading space: the parser reads the first
        // byte of every hunk line as its kind.
        .args(["-c", "diff.suppressBlankEmpty=false"])
        // A root commit lists and diffs its files like any other commit.
        .args(["-c", "log.showRoot=true"])
        .args(arguments);
    if options.noninteractive {
        process::disable_git_prompts(&mut command, cwd, arguments);
    }
    let bounds = Bounds {
        timeout: options.timeout,
        stdout_limit: invocation.output_limit,
        stderr_limit: STDERR_LIMIT,
    };
    let output = match invocation.input {
        Some(input) => process::run_bounded_with_input(&mut command, input, bounds),
        None => process::run_bounded(&mut command, bounds, None),
    }
    .map_err(|error| match error {
        RunError::StdoutExceeded => checkout_error(CheckoutFailureKind::Unknown, OUTPUT_EXCEEDED),
        RunError::TimedOut | RunError::StderrExceeded | RunError::Cancelled => {
            checkout_error(CheckoutFailureKind::Unknown, "Git command timed out")
        }
        RunError::Spawn(error) | RunError::Io(error) => io_error(&error),
    })?;
    let code = output.code();
    if !invocation.accepted_exit_codes.contains(&code) {
        let diagnostic = String::from_utf8_lossy(&output.stderr)
            .trim()
            .replace(['\r', '\n'], " ");
        let kind = classify_git_error(&diagnostic);
        return Err(checkout_error(
            kind,
            if diagnostic.is_empty() {
                format!("Git command failed with exit code {code}")
            } else {
                diagnostic
            },
        ));
    }
    Ok(output)
}

pub(super) fn git_write(cwd: &Path, arguments: &[&str]) -> Result<String, CheckoutRuntimeError> {
    run_git_with_timeout(cwd, arguments, &[0], COMMIT_OUTPUT_LIMIT, WRITE_TIMEOUT)
        .map(|output| output.stdout.trim_end().to_owned())
}

pub(super) fn git_write_noninteractive(
    cwd: &Path,
    arguments: &[&str],
) -> Result<String, CheckoutRuntimeError> {
    run_git_with_interaction(
        cwd,
        arguments,
        &[0],
        COMMIT_OUTPUT_LIMIT,
        GitRunOptions {
            timeout: WRITE_TIMEOUT,
            noninteractive: true,
        },
    )
    .map(|output| output.stdout.trim_end().to_owned())
}

pub(super) fn classify_git_error(message: &str) -> CheckoutFailureKind {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not a git repository") {
        CheckoutFailureKind::NotGitRepository
    } else if lower.contains("conflict") || lower.contains("unmerged") {
        CheckoutFailureKind::MergeConflict
    } else if lower.contains("unsafe") || lower.contains("outside") {
        CheckoutFailureKind::NotAllowed
    } else {
        CheckoutFailureKind::Unknown
    }
}

pub(super) fn io_error(error: &std::io::Error) -> CheckoutRuntimeError {
    checkout_error(CheckoutFailureKind::Unknown, error.to_string())
}

pub(super) fn checkout_error(
    kind: CheckoutFailureKind,
    message: impl Into<String>,
) -> CheckoutRuntimeError {
    CheckoutRuntimeError {
        kind,
        message: message.into(),
    }
}
