//! Official `layerfs` CLI adapter for Ait's managed `LayerFS` worktree home.
//!
//! Uses only standard official `layerfs` (2.0.1+) commands, scoped under `<worktrees>/.layerfs`
//! so Ait never collides with a user's personal `LayerFS` home.

use std::fs::{self, File, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use domain::workspace::worktrees::WorktreeError;
use serde_json::Value;

use crate::support::process::{self, Bounds, RunError};

/// Limit for one `layerfs` command, so a stuck daemon cannot block Ait forever.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
/// Limit for commands that move file contents, such as committing large build output.
const TRANSFER_TIMEOUT: Duration = Duration::from_mins(15);
/// Limit for checking whether `systemd-run` works here.
#[cfg(target_os = "linux")]
const SCOPE_PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;
/// [`Refusal::kind`] of a command that Ait stopped at its time limit.
pub(super) const TIMED_OUT: &str = "TimedOut";
/// [`Refusal::kind`] of a command that ended without an answer Ait can read.
pub(super) const BAD_ANSWER: &str = "BadAnswer";
/// Maximum workspaces per repository Store daemon (`LayerFS` default is 16, ceiling is 256).
const WORKSPACES_LIMIT: &str = "256";
/// Single project name inside each repository's dedicated `LayerFS` Store.
const PROJECT_NAME: &str = "repo";
/// Environment variable overriding the `layerfs` executable path (primarily for tests/bundles).
const PROGRAM_ENV: &str = "AIT_LAYERFS_PROGRAM";
/// Optional environment variable forwarded as `LAYERFS_BUILD` (for prebuilt bundle tests).
const BUILD_ENV: &str = "AIT_LAYERFS_BUILD";

/// Refusal returned by the `layerfs` CLI.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Refusal {
    /// Stable `LayerFS` error class (e.g. `Busy`, `NotFound`, `NotRun`).
    pub(super) kind: String,
    pub(super) message: String,
}

impl From<Refusal> for WorktreeError {
    fn from(refusal: Refusal) -> Self {
        if refusal.kind.is_empty() {
            WorktreeError::Io(format!("layerfs refused: {}", refusal.message))
        } else {
            WorktreeError::Io(format!(
                "layerfs refused ({}): {}",
                refusal.kind, refusal.message
            ))
        }
    }
}

pub(super) type Answer = Result<Value, Refusal>;

/// Runner bound to Ait's managed `LayerFS` root (`<worktrees_root>/.layerfs`).
#[derive(Debug, Clone)]
pub(super) struct LayerFsCli {
    program: PathBuf,
    build: Option<PathBuf>,
    root: PathBuf,
    limit: Option<Duration>,
}

impl LayerFsCli {
    /// Build a runner anchored under `<worktrees_root>/.layerfs`.
    pub(super) fn for_worktrees_root(
        worktrees_root: &Path,
        program_override: Option<&Path>,
    ) -> Result<Self, WorktreeError> {
        if !super::SUPPORTED {
            return Err(WorktreeError::Invalid(
                "LayerFS worktrees require Linux or macOS".to_owned(),
            ));
        }
        let program = program_override
            .map(Path::to_path_buf)
            .or_else(|| {
                std::env::var_os(PROGRAM_ENV)
                    .filter(|value| !value.is_empty())
                    .map(PathBuf::from)
            })
            .unwrap_or_else(|| PathBuf::from("layerfs"));
        let build = std::env::var_os(BUILD_ENV)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        Ok(Self {
            program,
            build,
            root: worktrees_root.join(".layerfs"),
            limit: None,
        })
    }

    #[cfg(test)]
    pub(super) fn with_limit(mut self, limit: Duration) -> Self {
        self.limit = Some(limit);
        self
    }

    /// Return the `LayerFS` home identity if this root has been initialized.
    pub(super) fn home(&self) -> Option<String> {
        fs::read_to_string(self.root.join("home-id"))
            .ok()
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty())
    }

    /// Return the path to the remembered repository registry for startup remount and sync.
    pub(super) fn has_registered_repositories(&self) -> bool {
        self.root.join("repositories.json").is_file()
    }

    /// Initialize Ait's isolated `LayerFS` home on first use and remember `common` for remount/sync.
    pub(super) fn prepare(&self, common: &Path) -> Result<String, WorktreeError> {
        fs::create_dir_all(&self.root)
            .map_err(|error| WorktreeError::Io(format!("{}: {error}", self.root.display())))?;
        let _guard = lock_file(&self.root.join("lock"))?;
        if self.home().is_none() {
            let layerfs_home = self.root.join("layerfs");
            fs::create_dir_all(&layerfs_home).map_err(|error| {
                WorktreeError::Io(format!("{}: {error}", layerfs_home.display()))
            })?;
            self.call(&["home", "init"])?;
            self.call(&[
                "machine",
                "update",
                host_machine_name(),
                "--workspaces",
                WORKSPACES_LIMIT,
            ])?;
            write_atomic(&self.root.join("home-id"), unique_id("home").as_bytes())?;
        }
        self.remember(common)?;
        self.home()
            .ok_or_else(|| WorktreeError::Io("LayerFS home-id missing after init".to_owned()))
    }

    /// Record `common` (the Git common directory) in `repositories.json`.
    fn remember(&self, common: &Path) -> Result<(), WorktreeError> {
        let common_str = common.to_str().ok_or_else(|| {
            WorktreeError::Invalid("Repository path is not valid UTF-8".to_owned())
        })?;
        let mut repositories = self.repositories()?;
        if repositories
            .iter()
            .any(|known| known == Path::new(common_str))
        {
            return Ok(());
        }
        repositories.push(PathBuf::from(common_str));
        let bytes = serde_json::to_vec_pretty(&repositories)
            .map_err(|error| WorktreeError::Io(error.to_string()))?;
        write_atomic(&self.root.join("repositories.json"), &bytes)
    }

    /// Return every repository common Git directory registered with this `LayerFS` root.
    pub(super) fn repositories(&self) -> Result<Vec<PathBuf>, WorktreeError> {
        let path = self.root.join("repositories.json");
        match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|error| WorktreeError::Io(format!("{}: {error}", path.display()))),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(WorktreeError::Io(format!("{}: {error}", path.display()))),
        }
    }

    /// Create `store` with one empty `repo` project.
    pub(super) fn create_store(&self, store: &str) -> Result<(), WorktreeError> {
        let empty = self.root.join(format!("empty-{store}"));
        fs::create_dir_all(&empty)
            .map_err(|error| WorktreeError::Io(format!("{}: {error}", empty.display())))?;
        let created = self.call(&["store", "create", store]).and_then(|_| {
            let folder = empty.to_string_lossy();
            self.call(&["project", "init", &project_name(store), &folder])
        });
        let _ = fs::remove_dir(&empty);
        created?;
        Ok(())
    }

    /// Fork `branch` from `from` inside `store/repo`.
    pub(super) fn fork(&self, store: &str, branch: &str, from: &str) -> Result<(), WorktreeError> {
        self.call(&["branch", "fork", &project_name(store), branch, from])?;
        Ok(())
    }

    /// Remove `branch` from `store/repo`; an already-removed branch counts as success.
    pub(super) fn remove_branch(&self, store: &str, branch: &str) -> Result<(), WorktreeError> {
        match self.call(&["branch", "remove", &project_name(store), branch]) {
            Ok(_) => Ok(()),
            Err(refusal) if refusal.kind == "NotFound" => Ok(()),
            Err(refusal) => Err(refusal.into()),
        }
    }

    /// Mount `branch` at the empty directory `path` as `host:<name>`.
    ///
    /// On Linux, passes `--writeback` (FUSE writeback cache) and isolates the daemon in a
    /// user `systemd-run --scope` when available so `aitd` restarts do not kill live mounts.
    /// On macOS, omits `--writeback` because `LayerFS`'s loopback `NFSv3` route refuses it.
    pub(super) fn mount(
        &self,
        store: &str,
        branch: &str,
        name: &str,
        path: &Path,
    ) -> Result<(), WorktreeError> {
        let path_str = path
            .to_str()
            .ok_or_else(|| WorktreeError::Invalid("Worktree path is not valid UTF-8".to_owned()))?;
        let project = project_name(store);
        let mut arguments = vec![
            "workspace",
            "mount",
            &project,
            branch,
            "--host",
            "--path",
            path_str,
            "--name",
            name,
        ];
        if cfg!(target_os = "linux") {
            arguments.push("--writeback");
        }
        self.call_in_scope(&arguments)?;
        Ok(())
    }

    /// Report whether `LayerFS` currently knows Workspace `host:<name>` in `store/repo`.
    pub(super) fn knows(&self, store: &str, name: &str) -> Result<bool, WorktreeError> {
        let project = project_name(store);
        let target = workspace_handle(name);
        let mut cursor: Option<String> = None;
        loop {
            let mut arguments = vec![
                "workspace",
                "list",
                "--project",
                &project,
                "--limit",
                "1000",
            ];
            if let Some(token) = &cursor {
                arguments.extend(["--cursor", token]);
            }
            let page = self.call(&arguments)?;
            let has_match = |key: &str| {
                page[key]
                    .as_array()
                    .is_some_and(|rows| rows.iter().any(|row| row["workspace"] == target))
            };
            if has_match("items") || has_match("kept") {
                return Ok(true);
            }
            match page["next_cursor"].as_str() {
                Some(next) if !next.is_empty() => cursor = Some(next.to_owned()),
                _ => return Ok(false),
            }
        }
    }

    /// Commit `host:<name>` into its `LayerFS` Branch.
    pub(super) fn commit(&self, name: &str, message: &str) -> Result<(), Refusal> {
        let handle = workspace_handle(name);
        self.call(&["workspace", "commit", &handle, "-m", message])?;
        Ok(())
    }

    /// Report whether files of `host:<name>` other than `.git` differ from its last commit.
    pub(super) fn has_changes(&self, name: &str) -> Result<bool, WorktreeError> {
        let answer = self.call(&["workspace", "status", &workspace_handle(name)])?;
        let changes = answer["changes"].as_array().map_or(&[][..], Vec::as_slice);
        Ok(answer["partial"] == true || changes.iter().any(|change| change["path"] != "/.git"))
    }

    /// Unmount `host:<name>`, discarding uncommitted changes.
    pub(super) fn unmount_discard(&self, name: &str) -> Result<(), Refusal> {
        let handle = workspace_handle(name);
        self.call(&["workspace", "unmount", &handle, "--discard"])
            .map(|_| ())
    }

    /// Attempt `store compact <store>`. Returns reclaimed bytes on success.
    pub(super) fn compact(&self, store: &str) -> Result<u64, Refusal> {
        let answer = self.call(&["store", "compact", store])?;
        Ok(answer["freed_bytes"].as_u64().unwrap_or(0))
    }

    fn prepare_command(&self, mut command: Command) -> Command {
        command
            .env("LAYERFS_ROOT", self.root.join("layerfs"))
            .env("LAYERFS_CALLER", "ait")
            // `/` is never a managed worktree, so the helper never pins a mount busy.
            .current_dir("/");
        if let Some(build) = &self.build {
            command.env("LAYERFS_BUILD", build);
        }
        command
    }

    fn call(&self, arguments: &[&str]) -> Answer {
        self.answer(Command::new(&self.program), arguments)
    }

    fn call_in_scope(&self, arguments: &[&str]) -> Answer {
        #[cfg(target_os = "linux")]
        {
            for literal in [&["--expand-environment=no"][..], &[]] {
                let make_scope = || {
                    let mut command = Command::new("systemd-run");
                    command
                        .args(["--user", "--scope", "--quiet", "--collect"])
                        .args(literal)
                        .arg("--");
                    command
                };
                if process::run_bounded(make_scope().arg("true"), bounds(SCOPE_PROBE_TIMEOUT), None)
                    .is_ok_and(|output| output.status.success())
                {
                    let mut command = make_scope();
                    command.arg(&self.program);
                    return self.answer(command, arguments);
                }
            }
        }
        self.call(arguments)
    }

    fn answer(&self, program: Command, arguments: &[&str]) -> Answer {
        let limit = self.limit.unwrap_or(match arguments {
            ["workspace", "commit" | "status", ..] | ["store", "compact", ..] => TRANSFER_TIMEOUT,
            _ => COMMAND_TIMEOUT,
        });
        let mut command = self.prepare_command(program);
        command.args(arguments).arg("--json");
        let output = process::run_bounded(&mut command, bounds(limit), None)
            .map_err(|error| self.not_answered(arguments, limit, error))?;
        parse_cli_output(
            arguments,
            output.status.success(),
            &output.stdout,
            &output.stderr,
        )
    }

    fn not_answered(&self, arguments: &[&str], limit: Duration, error: RunError) -> Refusal {
        let (kind, message) = match error {
            RunError::Spawn(error) if error.kind() == std::io::ErrorKind::NotFound => (
                "NotRun",
                format!(
                    "cannot run `{}` ({error}); install official LayerFS so `layerfs` is on PATH",
                    self.program.display()
                ),
            ),
            RunError::Spawn(error) | RunError::Io(error) => (
                "NotRun",
                format!("cannot run `{}`: {error}", self.program.display()),
            ),
            RunError::TimedOut | RunError::Cancelled => (
                TIMED_OUT,
                format!(
                    "`layerfs {}` did not finish within {} seconds",
                    arguments.join(" "),
                    limit.as_secs()
                ),
            ),
            RunError::StdoutExceeded | RunError::StderrExceeded => (
                BAD_ANSWER,
                format!("`layerfs {}` printed too much", arguments.join(" ")),
            ),
        };
        Refusal {
            kind: kind.to_owned(),
            message,
        }
    }
}

fn bounds(timeout: Duration) -> Bounds {
    Bounds {
        timeout,
        stdout_limit: OUTPUT_LIMIT,
        stderr_limit: OUTPUT_LIMIT,
    }
}

pub(super) fn parse_cli_output(
    arguments: &[&str],
    success: bool,
    stdout: &[u8],
    stderr: &[u8],
) -> Answer {
    if success {
        return serde_json::from_slice(stdout).map_err(|error| Refusal {
            kind: BAD_ANSWER.to_owned(),
            message: format!("`layerfs {}`: {error}", arguments.join(" ")),
        });
    }
    let text = String::from_utf8_lossy(stderr);
    let parsed = text
        .lines()
        .find_map(|line| serde_json::from_str::<Value>(line).ok());
    let field = |name: &str| {
        parsed
            .as_ref()
            .and_then(|value| value.get(name))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
    };
    Err(Refusal {
        kind: field("error").unwrap_or_default(),
        message: field("message").unwrap_or_else(|| text.trim().to_owned()),
    })
}

fn host_machine_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos-host"
    } else {
        "linux-host"
    }
}

fn project_name(store: &str) -> String {
    format!("{store}/{PROJECT_NAME}")
}

fn workspace_handle(name: &str) -> String {
    format!("host:{name}")
}

/// Acquire an exclusive advisory lock on `path`, blocking until available.
pub(super) fn lock_file(path: &Path) -> Result<File, WorktreeError> {
    let open = || -> std::io::Result<File> {
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        file.lock()?;
        Ok(file)
    };
    open().map_err(|error| WorktreeError::Io(format!("{}: {error}", path.display())))
}

/// Acquire an exclusive advisory lock on `path` within `limit`, returning an error on timeout.
pub(super) fn lock_file_within(path: &Path, limit: Duration) -> Result<File, WorktreeError> {
    let deadline = Instant::now() + limit;
    let file = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path)
        .map_err(|error| WorktreeError::Io(format!("{}: {error}", path.display())))?;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::Error(error)) => {
                return Err(WorktreeError::Io(format!("{}: {error}", path.display())));
            }
            Err(TryLockError::WouldBlock) if Instant::now() >= deadline => {
                return Err(WorktreeError::Io(format!(
                    "{}: timed out waiting for LayerFS repository lock",
                    path.display()
                )));
            }
            Err(TryLockError::WouldBlock) => {
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// Atomically write `bytes` to `path` via a sibling temporary file.
pub(super) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), WorktreeError> {
    let parent = path.parent().ok_or_else(|| {
        WorktreeError::Io(format!("{}: missing parent directory", path.display()))
    })?;
    let temp = parent.join(format!(".{}.tmp", unique_id("tmp")));
    let result = (|| -> std::io::Result<()> {
        let mut file = File::options().create_new(true).write(true).open(&temp)?;
        file.write_all(bytes)?;
        file.sync_data()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|error| WorktreeError::Io(format!("{}: {error}", path.display())))
}

/// Generate a collision-free identifier safe for `LayerFS` store/branch/workspace names.
pub(super) fn unique_id(prefix: &str) -> String {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    format!("{prefix}-{pid:x}-{nanos:x}-{seq:x}")
}
