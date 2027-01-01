//! Linux write confinement through bubblewrap's mount and user namespaces.
//!
//! Reads and networking retain the host view. Writable bind mounts are followed by
//! read-only mounts for protected entries, then writable mounts for reopened trees and
//! read-only mounts for the protected entries inside them. Reopened prefixes need no mount:
//! every prefix already lies inside a writable tree. No command is retried outside the
//! sandbox.

use std::ffi::OsStr;
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use domain::workspace::sandbox::WritePolicy;
use tokio::process::Command;

use provider_core::ports::agent_session::AgentSessionError;

mod launcher;
pub mod process;

pub(super) const BWRAP: &str = "/usr/bin/bwrap";
pub(super) static LAUNCHER: launcher::Launcher = launcher::Launcher::new();
const PROTECTED_DIRECTORIES: [&str; 14] = [
    // Git ignores an empty directory of this name, but refuses to work around an empty file.
    ".git",
    "hooks",
    "worktrees",
    "modules",
    "plugins",
    "bin",
    "shims",
    "extensions",
    "tools",
    "natives",
    "python-env",
    "profiles",
    "builtin",
    "mcp",
];

/// Wrap `program` with writable mounts from `policy`, returning a command ready for args.
///
/// Missing state directories and empty protected configuration entries are initialized
/// before mounting, so absent protected paths cannot be created by the confined process.
/// Returns `Unavailable` without bubblewrap, or `Failed` if preparation fails.
pub(super) fn command(program: &OsStr, policy: &WritePolicy) -> Result<Command, AgentSessionError> {
    if !Path::new(BWRAP).is_file() {
        tracing::error!("Sandboxed worktrees require /usr/bin/bwrap (install bubblewrap)");
        return Err(AgentSessionError::Unavailable);
    }
    prepare(policy).map_err(|error| {
        tracing::error!(error_kind = ?error.kind(), "Linux sandbox mount preparation failed");
        AgentSessionError::Failed
    })?;
    let hidden = super::hidden_masks(policy).map_err(|error| {
        tracing::error!(error_kind = ?error.kind(), "Linux sandbox hidden-state preparation failed");
        AgentSessionError::Failed
    })?;
    let mut command = Command::new(BWRAP);
    command.args([
        "--die-with-parent",
        "--new-session",
        "--unshare-user",
        "--unshare-pid",
        "--unshare-ipc",
        "--disable-userns",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/",
        "/",
        "--proc",
        "/proc",
        "--dev",
        "/dev",
    ]);
    let mut trees: Vec<&Path> = policy.trees().iter().map(PathBuf::as_path).collect();
    trees.extend([Path::new("/tmp"), Path::new("/var/tmp")]);
    for path in pinned(trees, policy.protected().iter().map(PathBuf::as_path)) {
        mount(&mut command, "--bind", path);
    }
    for path in policy.protected() {
        mount(&mut command, "--ro-bind", path);
    }
    // Later mounts cover earlier ones, pins included: reopen trees inside protections, then
    // protect again the entries inside the reopened trees.
    let reopened = policy.reopened().iter().map(PathBuf::as_path).collect();
    for path in pinned(reopened, policy.reprotected()) {
        mount(&mut command, "--bind", path);
    }
    for path in policy.reprotected() {
        mount(&mut command, "--ro-bind", path);
    }
    // Hide daemon state last, after allowances and protections are in place. Revealed trees
    // are never part of a mask, so their existing mounts stay visible.
    for mask in hidden {
        match mask {
            super::HiddenMask::Directory(path) => {
                command.arg("--tmpfs").arg(path);
            }
            super::HiddenMask::File(path) => {
                command.arg("--ro-bind").arg("/dev/null").arg(path);
            }
        }
    }
    command.arg("--").arg(program);
    Ok(command)
}

/// Return `trees` with the ancestors of `protected` entries inside them, parents first.
///
/// The ancestors become mount points too: otherwise renaming one could move its protected
/// mount away and let the Agent recreate an unprotected entry at the original name.
fn pinned<'a>(
    mut trees: Vec<&'a Path>,
    protected: impl Iterator<Item = &'a Path>,
) -> Vec<&'a Path> {
    for protected in protected {
        for parent in protected.ancestors().skip(1) {
            if trees.contains(&parent) || !trees.iter().any(|tree| parent.starts_with(tree)) {
                break;
            }
            trees.push(parent);
        }
    }
    trees.sort_unstable();
    trees.dedup();
    trees
}

fn mount(command: &mut Command, option: &str, path: &Path) {
    command.arg(option).arg(path).arg(path);
}

fn prepare(policy: &WritePolicy) -> io::Result<()> {
    // Bind mounts cannot express filename prefixes. Claude relocates its global state
    // into its existing config directory, where the entire prefix is already writable.
    if policy
        .prefixes()
        .iter()
        .any(|prefix| !policy.trees().iter().any(|tree| prefix.starts_with(tree)))
    {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "unmounted writable prefix",
        ));
    }
    for path in policy.trees() {
        fs::create_dir_all(path)?;
    }
    for path in policy.protected() {
        protect(path)?;
    }
    Ok(())
}

fn protect(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            // A mount follows symlinks; the writable link could then be replaced to bypass
            // the protected name. Refuse that layout instead of protecting only its target.
            return regular_entry(&metadata);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    // A nested entry, such as OMP's `agent/config.yml`, may lack its parent inside the tree.
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    if path
        .file_name()
        .is_some_and(|name| PROTECTED_DIRECTORIES.iter().any(|entry| name == *entry))
    {
        return fs::create_dir_all(path);
    }
    // An absent commondir means the private Git directory is also the common one.
    // Materialize that same meaning so bind mounting the pointer does not break Git.
    let initial = if path.file_name().is_some_and(|name| name == "commondir") {
        b".\n".as_slice()
    } else if path.extension().is_some_and(|extension| {
        ["json", "jsonc", "yaml", "yml"]
            .iter()
            .any(|kind| extension == *kind)
    }) {
        b"{}\n".as_slice()
    } else {
        b"".as_slice()
    };
    seed(path, initial)
}

fn regular_entry(metadata: &fs::Metadata) -> io::Result<()> {
    if (metadata.is_file() && metadata.nlink() == 1) || metadata.is_dir() {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "protected entry must be a singly-linked regular file or directory",
        ))
    }
}

fn seed(path: &Path, contents: &[u8]) -> io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "seed destination has no parent",
        )
    })?;
    let mut staging = tempfile::NamedTempFile::new_in(parent)?;
    staging.write_all(contents)?;
    staging.as_file().sync_all()?;
    match staging.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
            regular_entry(&fs::symlink_metadata(path)?)
        }
        Err(error) => Err(error.error),
    }
}

/// Resolve Claude's sandbox config directory without granting writes to its home directory.
///
/// `variable` supplies the effective launch environment. An explicit config directory is
/// preserved. Otherwise seed the native global settings in `~/.claude/.claude.json` once;
/// credentials and history remain in the same `~/.claude` directory.
///
/// # Errors
///
/// Returns the I/O failure when `HOME` is not absolute or the settings cannot be seeded.
pub fn claude_config_dir(variable: &dyn Fn(&str) -> Option<String>) -> io::Result<PathBuf> {
    if let Some(directory) = variable("CLAUDE_CONFIG_DIR").filter(|value| !value.is_empty()) {
        return Ok(PathBuf::from(directory));
    }
    let home = variable("HOME")
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "HOME is not absolute"))?;
    let directory = home.join(".claude");
    fs::create_dir_all(&directory)?;
    let destination = directory.join(".claude.json");
    if !destination.try_exists()? {
        match fs::read(home.join(".claude.json")) {
            Ok(contents) => seed(&destination, &contents)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(directory)
}

#[cfg(test)]
mod tests;
