//! Where the daemon keeps each piece of state inside its data directory.
//!
//! Every path below is relative to one data directory; `docs/architecture/host.md` describes
//! what each holds. Naming a path here keeps every reader and writer of a file on the same name.

use std::path::{Path, PathBuf};

/// Host identity, `server-id`.
pub(crate) fn server_id(data: &Path) -> PathBuf {
    data.join("server-id")
}

/// The exclusive instance lock, `instance.lock`.
pub(crate) fn instance_lock(data: &Path) -> PathBuf {
    data.join("instance.lock")
}

/// The local API token, `local-api.token`.
pub(crate) fn local_api_token(data: &Path) -> PathBuf {
    data.join("local-api.token")
}

/// Startup configuration, `config.toml`.
pub(crate) fn startup_config(data: &Path) -> PathBuf {
    data.join("config.toml")
}

/// Daemon configuration that may change while running, `config.json`.
pub(crate) fn daemon_config(data: &Path) -> PathBuf {
    data.join("config.json")
}

/// Diagnostic reports, `diagnostics/`.
pub(crate) fn diagnostics(data: &Path) -> PathBuf {
    data.join("diagnostics")
}

/// Machine authorization credentials, `device/`.
pub(crate) fn device(data: &Path) -> PathBuf {
    data.join("device")
}

/// The running daemon's online status snapshot, `device/status.json`.
pub(crate) fn device_status(data: &Path) -> PathBuf {
    device(data).join("status.json")
}

/// Share settings, `hub/shares.json`.
pub(crate) fn hub_shares(data: &Path) -> PathBuf {
    data.join("hub/shares.json")
}

/// Publications awaiting delivery to the center, `hub/publications.json`.
pub(crate) fn hub_publications(data: &Path) -> PathBuf {
    data.join("hub/publications.json")
}

/// Project records, `projects/projects.json`.
pub(crate) fn projects(data: &Path) -> PathBuf {
    data.join("projects/projects.json")
}

/// Workspace records, `projects/workspaces.json`.
pub(crate) fn workspaces(data: &Path) -> PathBuf {
    data.join("projects/workspaces.json")
}

/// Project icons, `projects/icons/`.
pub(crate) fn project_icons(data: &Path) -> PathBuf {
    data.join("projects/icons")
}

/// Agent records, `agents/agents.json`.
pub(crate) fn agents(data: &Path) -> PathBuf {
    data.join("agents/agents.json")
}

/// Agent Timelines, `agents/timeline.sqlite3`.
pub(crate) fn timeline(data: &Path) -> PathBuf {
    data.join("agents/timeline.sqlite3")
}

/// Side questions, `agents/side-questions.sqlite3`.
pub(crate) fn side_questions(data: &Path) -> PathBuf {
    data.join("agents/side-questions.sqlite3")
}

/// The saved Provider catalog, `agents/provider-catalog.json`.
pub(crate) fn provider_catalog(data: &Path) -> PathBuf {
    data.join("agents/provider-catalog.json")
}

/// Images that Timelines refer to, `agents/provider-images/`.
pub(crate) fn provider_images(data: &Path) -> PathBuf {
    data.join("agents/provider-images")
}

/// Creation receipts, `creations/receipts.json`.
pub(crate) fn creation_receipts(data: &Path) -> PathBuf {
    data.join("creations/receipts.json")
}

/// Workspace notepads, `notepads/`.
pub(crate) fn notepads(data: &Path) -> PathBuf {
    data.join("notepads")
}

/// Managed worktree checkouts, `worktrees/`.
pub(crate) fn worktrees(data: &Path) -> PathBuf {
    data.join("worktrees")
}

/// Schedules, `schedules/schedules.json`.
pub(crate) fn schedules(data: &Path) -> PathBuf {
    data.join("schedules/schedules.json")
}

/// Bot records, `workspace-bots/`.
pub(crate) fn workspace_bots(data: &Path) -> PathBuf {
    data.join("workspace-bots")
}

/// Version 1 multi-Bot storage, `bots/`, discarded at startup.
///
/// Removed in 0.4.0 with `bot::legacy` (docs/plans/README.md, compatibility cleanup).
pub(crate) fn legacy_bots(data: &Path) -> PathBuf {
    data.join("bots")
}

/// Push tokens that clients registered, `push-tokens.json`.
pub(crate) fn push_tokens(data: &Path) -> PathBuf {
    data.join("push-tokens.json")
}

/// The default home for Agent processes without `HOME`, `agent-home/`.
pub(crate) fn agent_home(data: &Path) -> PathBuf {
    data.join("agent-home")
}

/// The default Skill bundle source, `skills-bundle/`.
pub(crate) fn skills_bundle(data: &Path) -> PathBuf {
    data.join("skills-bundle")
}

/// State of distributed Skills, `skills-state/`.
pub(crate) fn skills_state(data: &Path) -> PathBuf {
    data.join("skills-state")
}

/// Local speech models, `models/local-speech/`.
pub(crate) fn local_speech_models(data: &Path) -> PathBuf {
    data.join("models/local-speech")
}

/// The terminal host socket, `terminal-host.sock`.
#[cfg(all(unix, not(test)))]
pub(crate) fn terminal_host_socket(data: &Path) -> PathBuf {
    data.join("terminal-host.sock")
}
