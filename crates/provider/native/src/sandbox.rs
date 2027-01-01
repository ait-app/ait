//! OS write confinement for native provider processes launched in a sandboxed Workspace.
//!
//! [`command`] resolves the domain [`WritePolicy`] for one launch and [`spawn`] starts the
//! configured process with the required lifetime. macOS uses Seatbelt and Linux uses
//! bubblewrap; other platforms fail closed.

use std::ffi::OsStr;
use std::io;
use std::path::{Component, Path, PathBuf};

use domain::workspace::sandbox::{
    DAEMON_USER_CONTENT, WorkspaceSandbox, WriteConfinement, WritePolicy,
};
use tokio::process::{Child, Command};

use provider_core::ports::agent_session::AgentSessionError;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
mod seatbelt;

/// How a provider state location is matched.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StateMatch {
    /// The directory and everything below it.
    Tree,
    /// Every path spelled with this prefix, such as a state file and its atomic-write siblings.
    Prefix,
}

/// One provider-owned state location that a confined Agent process must keep writing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StateLocation {
    /// Environment variable naming the location, or its base directory, when set.
    variable: Option<&'static str>,
    /// Child below the variable's value; empty when the variable names the location itself.
    child: &'static str,
    /// Location below the home directory when the variable is unset.
    home: &'static str,
    /// Directory tree or path-spelling prefix.
    matching: StateMatch,
    /// Entries below the location that unconfined sessions execute or obey.
    protected: &'static [&'static str],
}

impl StateLocation {
    /// Directory tree at `variable`'s value (joined with `child`), or at `home` when it is unset.
    ///
    /// `protected` names entries below the tree that stay read-only for confined processes.
    #[must_use]
    pub const fn tree(
        variable: Option<&'static str>,
        child: &'static str,
        home: &'static str,
        protected: &'static [&'static str],
    ) -> Self {
        Self {
            variable,
            child,
            home,
            matching: StateMatch::Tree,
            protected,
        }
    }
}

/// Claude Code configuration, credentials index, session history and MCP logs.
pub const CLAUDE_STATE: &[StateLocation] = &[
    StateLocation::tree(
        Some("CLAUDE_CONFIG_DIR"),
        "",
        ".claude",
        &["settings.json", "plugins"],
    ),
    StateLocation {
        variable: Some("CLAUDE_CONFIG_DIR"),
        child: ".claude.json",
        home: ".claude.json",
        matching: StateMatch::Prefix,
        protected: &[],
    },
    StateLocation::tree(None, "", ".cache/claude", &[]),
    #[cfg(target_os = "macos")]
    StateLocation::tree(None, "", "Library/Caches/claude-cli-nodejs", &[]),
];

/// Codex sessions, logs, authentication and state databases.
pub const CODEX_STATE: &[StateLocation] = &[StateLocation::tree(
    Some("CODEX_HOME"),
    "",
    ".codex",
    &["config.toml"],
)];

/// Pi agent configuration and session history.
///
/// Protected are the entries later unconfined Pi sessions execute or obey: downloaded tool
/// binaries, extension code, MCP server commands, `!command` keys in models, saved project
/// trust that loads project extensions, and settings with package declarations.
pub const PI_STATE: &[StateLocation] = &[
    StateLocation::tree(
        Some("PI_CODING_AGENT_DIR"),
        "",
        ".pi/agent",
        &[
            "bin",
            "extensions",
            "mcp.json",
            "models.json",
            "settings.json",
            "trust.json",
        ],
    ),
    StateLocation::tree(
        Some("PI_CODING_AGENT_SESSION_DIR"),
        "",
        ".pi/agent/sessions",
        &[],
    ),
];

/// `OpenCode` XDG data, state, cache and configuration directories.
pub const OPENCODE_STATE: &[StateLocation] = &[
    StateLocation::tree(
        Some("XDG_DATA_HOME"),
        "opencode",
        ".local/share/opencode",
        &[],
    ),
    StateLocation::tree(
        Some("XDG_STATE_HOME"),
        "opencode",
        ".local/state/opencode",
        &[],
    ),
    StateLocation::tree(Some("XDG_CACHE_HOME"), "opencode", ".cache/opencode", &[]),
    StateLocation::tree(
        Some("XDG_CONFIG_HOME"),
        "opencode",
        ".config/opencode",
        &["opencode.json", "opencode.jsonc", "config.json"],
    ),
];

/// `MiniMax` Code configuration, sessions and runtime state.
///
/// `mcp` holds the approvals that let unconfined sessions start a workspace's MCP servers.
pub const MINIMAX_STATE: &[StateLocation] = &[StateLocation::tree(
    None,
    "",
    ".minimax",
    &["config.yaml", "bin", "mcp", "plugins", "shims"],
)];

/// Antigravity CLI conversations, summaries, auth state, caches and logs.
pub const ANTIGRAVITY_STATE: &[StateLocation] = &[StateLocation::tree(
    None,
    "",
    ".gemini/antigravity-cli",
    &["builtin", "hooks.json", "plugins", "settings.json"],
)];

/// Build the native command for `program`, confined when `confinement` is present.
///
/// # Arguments
///
/// * `program` - Native executable, exactly as the adapter would launch it unconfined.
/// * `confinement` - Sandboxed Workspace placement, or none for an ordinary launch.
/// * `state` - Provider state locations the native process must keep writing.
/// * `variable` - Environment lookup that sees the adapter's overrides before the daemon's.
///
/// # Returns
///
/// A command whose later arguments, environment and working directory reach `program`.
/// Start it with [`spawn`] so a sandbox can outlive the calling thread.
///
/// # Errors
///
/// Returns `Unavailable` when this platform has no write sandbox, and `Failed` when the
/// Workspace root, a worktree's Git directories or the home directory cannot be resolved.
pub fn command(
    program: &Path,
    confinement: Option<&WriteConfinement>,
    state: &[StateLocation],
    variable: &dyn Fn(&str) -> Option<String>,
) -> Result<Command, AgentSessionError> {
    let Some(confinement) = confinement else {
        return Ok(Command::new(program));
    };
    confined(program, confinement, state, variable)
}

/// Start a configured provider `command` and return its owned child on the current Tokio runtime.
/// Linux bubblewrap monitors must be created by a thread that lives as long as the daemon.
///
/// # Errors
///
/// Returns the launcher's or operating system's spawn error without retrying unconfined.
pub fn spawn(command: &mut Command) -> io::Result<Child> {
    #[cfg(target_os = "linux")]
    if command.as_std().get_program() == linux::BWRAP {
        return linux::LAUNCHER.spawn(command);
    }
    command.spawn()
}

fn confined(
    program: &Path,
    confinement: &WriteConfinement,
    state: &[StateLocation],
    variable: &dyn Fn(&str) -> Option<String>,
) -> Result<Command, AgentSessionError> {
    let policy = policy(confinement, state, variable).map_err(|error| {
        tracing::error!(
            error_kind = ?error.kind(),
            "Sandboxed Workspace write policy is unresolvable"
        );
        AgentSessionError::Failed
    })?;
    backend(program.as_os_str(), &policy)
}

#[cfg(target_os = "macos")]
use seatbelt::command as backend;

#[cfg(target_os = "linux")]
use linux::command as backend;

/// Refuse to launch unconfined where no write sandbox backend exists yet.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn backend(_program: &OsStr, _policy: &WritePolicy) -> Result<Command, AgentSessionError> {
    tracing::error!(
        "Sandboxed Workspace Agents require macOS or Linux; refusing an unconfined launch"
    );
    Err(AgentSessionError::Unavailable)
}

/// Resolve the writable locations for one confined launch.
///
/// A sandboxed worktree opens the checkout and its Git directories; a read-only Workspace
/// opens no project location and seals its root. Both keep provider state and `TMPDIR`.
///
/// # Errors
///
/// Returns resolution failures for the Workspace root, a worktree's Git directories or the
/// home directory.
fn policy(
    confinement: &WriteConfinement,
    state: &[StateLocation],
    variable: &dyn Fn(&str) -> Option<String>,
) -> io::Result<WritePolicy> {
    let root = confinement.root().canonicalize()?;
    let mut policy = match confinement.level() {
        WorkspaceSandbox::WorktreeWrites if confinement.is_isolated_directory() => {
            WritePolicy::isolated_directory(&root)
        }
        WorkspaceSandbox::WorktreeWrites => {
            let (git_dir, common_dir) = git_dirs(&root)?;
            WritePolicy::worktree(&root, &git_dir, &common_dir)
        }
        WorkspaceSandbox::ReadOnly => WritePolicy::read_only(&root),
    };
    let home = variable("HOME")
        .filter(|home| Path::new(home).is_absolute())
        .map(PathBuf::from)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "HOME is not absolute"))?;
    for location in state {
        let configured = location
            .variable
            .and_then(variable)
            .filter(|value| !value.is_empty());
        let path = configured.map_or_else(
            || home.join(location.home),
            |value| home.join(value).join(location.child),
        );
        let path = real_path(&path)?;
        for entry in location.protected {
            policy.protect(path.join(entry));
        }
        match location.matching {
            StateMatch::Tree => policy.allow_tree(path),
            StateMatch::Prefix => policy.allow_prefix(path),
        }
    }
    if let Some(temporary) = variable("TMPDIR").filter(|path| Path::new(path).is_absolute()) {
        policy.allow_tree(real_path(Path::new(&temporary))?);
    }
    if let Some(data_directory) = confinement.daemon_state() {
        let hidden = real_path(data_directory)?;
        for content in DAEMON_USER_CONTENT {
            policy.reveal_tree(hidden.join(content));
        }
        policy.hide(hidden);
    }
    Ok(policy)
}

/// One part of a hidden tree that a backend must mask instead of exposing as-is.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum HiddenMask {
    /// A regular file or other non-directory entry.
    File(PathBuf),
    /// A directory and everything below it.
    Directory(PathBuf),
}

#[cfg(any(target_os = "linux", test))]
impl HiddenMask {
    pub(super) fn path(&self) -> &Path {
        match self {
            Self::File(path) | Self::Directory(path) => path,
        }
    }
}

/// Split the hidden trees of `policy` into disjoint files and directories to mask.
///
/// Entries inside readable trees or files are left untouched, and ancestors of readable
/// entries stay visible so those entries remain reachable. Symlinks in masked regions are
/// refused rather than followed, because masking their path could act on another target.
#[cfg(any(target_os = "linux", test))]
pub(super) fn hidden_masks(policy: &WritePolicy) -> io::Result<Vec<HiddenMask>> {
    let trees: Vec<&Path> = policy.readable_trees().collect();
    let files: Vec<&Path> = policy
        .readable_files()
        .iter()
        .map(PathBuf::as_path)
        .collect();
    let readable = [trees, files].concat();
    let mut masks = Vec::new();
    for hidden in policy.hidden() {
        collect_hidden_masks(hidden, &readable, &mut masks)?;
    }
    masks.sort_by(|left, right| left.path().cmp(right.path()));
    Ok(masks)
}

#[cfg(any(target_os = "linux", test))]
fn collect_hidden_masks(
    path: &Path,
    readable: &[&Path],
    masks: &mut Vec<HiddenMask>,
) -> io::Result<()> {
    if readable.iter().any(|entry| path.starts_with(entry)) {
        return Ok(());
    }
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if metadata.file_type().is_symlink() {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "hidden daemon state contains a symlink",
        ));
    }
    let has_readable_below = readable
        .iter()
        .any(|entry| *entry != path && entry.starts_with(path));
    if !has_readable_below {
        masks.push(if metadata.is_dir() {
            HiddenMask::Directory(path.to_owned())
        } else {
            HiddenMask::File(path.to_owned())
        });
        return Ok(());
    }
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "a readable path lies below a non-directory hidden path",
        ));
    }
    let mut entries = std::fs::read_dir(path)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    entries.sort();
    for entry in entries {
        if readable.iter().any(|kept| entry.starts_with(kept)) {
            continue;
        }
        if readable.iter().any(|kept| kept.starts_with(&entry)) {
            collect_hidden_masks(&entry, readable, masks)?;
        } else {
            let metadata = std::fs::symlink_metadata(&entry)?;
            if metadata.file_type().is_symlink() {
                return Err(io::Error::new(
                    io::ErrorKind::Unsupported,
                    "hidden daemon state contains a symlink",
                ));
            }
            masks.push(if metadata.is_dir() {
                HiddenMask::Directory(entry)
            } else {
                HiddenMask::File(entry)
            });
        }
    }
    Ok(())
}

/// Return the private and common Git directories of the checkout at real path `worktree`.
fn git_dirs(worktree: &Path) -> io::Result<(PathBuf, PathBuf)> {
    let marker = worktree.join(".git");
    if marker.is_dir() {
        let git_dir = marker.canonicalize()?;
        return Ok((git_dir.clone(), git_dir));
    }
    let contents = std::fs::read_to_string(&marker)?;
    let pointer = contents
        .lines()
        .find_map(|line| line.strip_prefix("gitdir:"))
        .map(str::trim)
        .filter(|pointer| !pointer.is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "malformed .git file"))?;
    let git_dir = worktree.join(pointer).canonicalize()?;
    let common_dir = match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(common) => git_dir.join(common.trim()).canonicalize()?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => git_dir.clone(),
        Err(error) => return Err(error),
    };
    Ok((git_dir, common_dir))
}

/// Resolve `path` through its nearest existing ancestor, so a missing state directory still
/// matches the real location Seatbelt compares against once the provider creates it.
fn real_path(path: &Path) -> io::Result<PathBuf> {
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir | Component::CurDir))
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "state paths must be normalized",
        ));
    }
    let mut missing: Vec<&OsStr> = Vec::new();
    let mut existing = path;
    loop {
        match existing.canonicalize() {
            Ok(real) => {
                return Ok(missing
                    .iter()
                    .rev()
                    .fold(real, |path, name| path.join(name)));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                missing.push(existing.file_name().ok_or(error)?);
                existing = existing
                    .parent()
                    .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
            }
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests;
