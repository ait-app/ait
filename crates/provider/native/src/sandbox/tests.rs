use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use domain::workspace::records::PersistedWorkspaceRecord;

use super::*;

#[cfg(target_os = "macos")]
mod enforcement;

pub(super) fn confinement(root: &Path) -> WriteConfinement {
    let record: PersistedWorkspaceRecord = serde_json::from_value(serde_json::json!({
        "workspaceId": "wks_0123456789abcdef",
        "projectId": "prj_1",
        "cwd": root,
        "kind": "worktree",
        "displayName": "feature",
        "worktreeRoot": root,
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null,
        "sandbox": "worktree_writes",
    }))
    .expect("valid workspace record");
    WriteConfinement::for_workspace(&record).expect("sandboxed workspace")
}

/// Confinement of a read-only Workspace on the existing directory `root`.
pub(super) fn read_only(root: &Path) -> WriteConfinement {
    let record: PersistedWorkspaceRecord = serde_json::from_value(serde_json::json!({
        "workspaceId": "wks_0123456789abcdef",
        "projectId": "prj_1",
        "cwd": root,
        "kind": "directory",
        "displayName": "project",
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null,
        "readOnly": true,
    }))
    .expect("valid workspace record");
    WriteConfinement::for_workspace(&record).expect("read-only workspace")
}

/// Confinement of a sandboxed Workspace on the isolated copy `root` of the directory `source`.
pub(super) fn isolated(root: &Path, source: &Path) -> WriteConfinement {
    let record: PersistedWorkspaceRecord = serde_json::from_value(serde_json::json!({
        "workspaceId": "wks_0123456789abcdef",
        "projectId": "prj_1",
        "cwd": root,
        "kind": "directory",
        "displayName": "copy",
        "worktreeRoot": root,
        "isManagedWorktree": true,
        "mainRepoRoot": source,
        "createdAt": "2026-01-01T00:00:00Z",
        "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null,
        "sandbox": "worktree_writes",
    }))
    .expect("valid workspace record");
    WriteConfinement::for_workspace(&record).expect("sandboxed workspace")
}

/// A main checkout at `repo` and a linked worktree at `wt`, as `git worktree add` lays out.
struct LinkedWorktree {
    _root: tempfile::TempDir,
    base: PathBuf,
}

impl LinkedWorktree {
    fn new(pointer: &str) -> Self {
        let root = tempfile::tempdir().expect("temporary directory");
        let base = root.path().to_path_buf();
        let private = base.join("repo/.git/worktrees/wt");
        fs::create_dir_all(&private).expect("private git dir");
        fs::write(private.join("commondir"), "../..\n").expect("commondir");
        fs::create_dir_all(base.join("wt")).expect("worktree");
        fs::write(base.join("wt/.git"), format!("gitdir: {pointer}\n")).expect("git pointer");
        Self { _root: root, base }
    }

    fn absolute() -> Self {
        let worktree = Self::new("placeholder");
        let pointer = worktree.base.join("repo/.git/worktrees/wt");
        fs::write(
            worktree.base.join("wt/.git"),
            format!("gitdir: {}\n", pointer.display()),
        )
        .expect("git pointer");
        worktree
    }

    fn real(&self, path: &str) -> PathBuf {
        self.base.join(path).canonicalize().expect("existing path")
    }
}

fn lookup(variables: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let variables: BTreeMap<String, String> = variables
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect();
    move |name| variables.get(name).cloned()
}

#[test]
fn unconfined_launch_runs_the_program_directly() {
    let command = command(Path::new("/bin/echo"), None, CODEX_STATE, &lookup(&[]))
        .expect("unconfined command");

    assert_eq!(command.as_std().get_program(), "/bin/echo");
    assert_eq!(command.as_std().get_args().count(), 0);
}

#[test]
fn policy_resolves_symlinks_and_includes_the_common_git_dir() {
    let worktree = LinkedWorktree::absolute();
    let home = tempfile::tempdir().expect("home");
    let link = worktree.base.join("link");
    std::os::unix::fs::symlink(worktree.base.join("wt"), &link).expect("symlink");
    let home_path = home.path().to_str().expect("utf-8 home");

    let policy = policy(&confinement(&link), &[], &lookup(&[("HOME", home_path)]))
        .expect("resolvable policy");

    let real_worktree = worktree.real("wt");
    let common = worktree.real("repo/.git");
    assert_ne!(real_worktree, link, "the symlink is resolved");
    assert_eq!(policy.trees(), [real_worktree.clone(), common.clone()]);
    assert!(policy.protected().contains(&real_worktree.join(".git")));
    assert!(policy.protected().contains(&common.join("config")));
    assert!(policy.protected().contains(&common.join("hooks")));
}

#[test]
fn relative_git_pointer_is_resolved_against_the_worktree() {
    let worktree = LinkedWorktree::new("../repo/.git/worktrees/wt");
    let home = tempfile::tempdir().expect("home");

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        &[],
        &lookup(&[("HOME", home.path().to_str().expect("utf-8 home"))]),
    )
    .expect("resolvable policy");

    assert!(policy.trees().contains(&worktree.real("repo/.git")));
}

#[test]
fn main_checkout_uses_its_git_directory_for_both_roles() {
    let root = tempfile::tempdir().expect("checkout");
    fs::create_dir(root.path().join(".git")).expect("git dir");

    let policy = policy(
        &confinement(root.path()),
        &[],
        &lookup(&[("HOME", "/nonexistent-home")]),
    )
    .expect("resolvable policy");

    let real = root.path().canonicalize().expect("real checkout");
    assert_eq!(policy.trees(), [real.clone(), real.join(".git")]);
}

#[test]
fn malformed_git_pointer_fails_closed() {
    let worktree = LinkedWorktree::new("");

    let error = policy(
        &confinement(&worktree.base.join("wt")),
        &[],
        &lookup(&[("HOME", "/home")]),
    )
    .expect_err("malformed pointer");

    assert_eq!(error.kind(), io::ErrorKind::InvalidData);
}

#[test]
fn state_locations_follow_overrides_defaults_prefixes_and_protections() {
    let worktree = LinkedWorktree::absolute();
    let home = tempfile::tempdir().expect("home");
    let override_dir = tempfile::tempdir().expect("override");
    let real_home = home.path().canonicalize().expect("real home");
    let real_override = override_dir.path().canonicalize().expect("real override");

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        CLAUDE_STATE,
        &lookup(&[
            ("HOME", home.path().to_str().expect("utf-8 home")),
            ("TMPDIR", override_dir.path().to_str().expect("utf-8 tmp")),
        ]),
    )
    .expect("resolvable policy");

    assert!(
        policy.trees().contains(&real_home.join(".claude")),
        "a missing state directory resolves through its existing parent"
    );
    assert_eq!(
        policy
            .trees()
            .contains(&real_home.join("Library/Caches/claude-cli-nodejs")),
        cfg!(target_os = "macos")
    );
    assert!(
        policy.trees().contains(&real_override),
        "TMPDIR is writable"
    );
    assert_eq!(policy.prefixes(), [real_home.join(".claude.json")]);
    assert!(
        policy
            .protected()
            .contains(&real_home.join(".claude/settings.json"))
    );

    let configured = policy_for_codex(&worktree, &real_home, &real_override);
    assert!(configured.trees().contains(&real_override));
    assert!(!configured.trees().contains(&real_home.join(".codex")));
    assert!(
        configured
            .protected()
            .contains(&real_override.join("config.toml"))
    );
}

fn policy_for_codex(worktree: &LinkedWorktree, home: &Path, codex_home: &Path) -> WritePolicy {
    policy(
        &confinement(&worktree.base.join("wt")),
        CODEX_STATE,
        &lookup(&[
            ("HOME", home.to_str().expect("utf-8 home")),
            ("CODEX_HOME", codex_home.to_str().expect("utf-8 codex home")),
        ]),
    )
    .expect("resolvable policy")
}

#[test]
fn xdg_base_variables_are_joined_with_the_provider_child() {
    let worktree = LinkedWorktree::absolute();
    let data = tempfile::tempdir().expect("xdg data");
    let real_data = data.path().canonicalize().expect("real data");

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        OPENCODE_STATE,
        &lookup(&[
            ("HOME", "/nonexistent-home"),
            ("XDG_DATA_HOME", data.path().to_str().expect("utf-8 data")),
        ]),
    )
    .expect("resolvable policy");

    assert!(policy.trees().contains(&real_data.join("opencode")));
    assert!(
        policy
            .trees()
            .contains(&PathBuf::from("/nonexistent-home/.config/opencode"))
    );
}

#[test]
fn a_confined_minimax_agent_cannot_approve_workspace_mcp_servers() {
    let worktree = LinkedWorktree::absolute();

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        MINIMAX_STATE,
        &lookup(&[("HOME", "/nonexistent-home")]),
    )
    .expect("resolvable policy");

    let state = PathBuf::from("/nonexistent-home/.minimax");
    assert!(policy.trees().contains(&state));
    assert!(policy.protected().contains(&state.join("mcp")));
}

#[test]
fn missing_or_relative_home_fails_closed() {
    let worktree = LinkedWorktree::absolute();
    let root = worktree.base.join("wt");

    for variables in [&[][..], &[("HOME", "relative/home")][..]] {
        let error = policy(&confinement(&root), CODEX_STATE, &lookup(variables))
            .expect_err("home is required");
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
    }
}

#[test]
fn unnormalized_state_paths_are_rejected() {
    let worktree = LinkedWorktree::absolute();

    let error = policy(
        &confinement(&worktree.base.join("wt")),
        CODEX_STATE,
        &lookup(&[("HOME", "/home"), ("CODEX_HOME", "/home/../etc")]),
    )
    .expect_err("parent components are rejected");

    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
}

#[test]
fn unresolvable_worktree_fails_the_launch() {
    let missing = tempfile::tempdir().expect("parent").path().join("gone");

    let result = command(
        Path::new("/bin/sh"),
        Some(&confinement(&missing)),
        CODEX_STATE,
        &lookup(&[("HOME", "/home")]),
    );

    assert_eq!(result.err(), Some(AgentSessionError::Failed));
}

#[test]
fn antigravity_state_allows_cli_directory_and_protects_configuration() {
    let worktree = LinkedWorktree::absolute();
    let home = tempfile::tempdir().expect("home");
    let real_home = home.path().canonicalize().expect("real home");

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        ANTIGRAVITY_STATE,
        &lookup(&[("HOME", home.path().to_str().expect("utf-8 home"))]),
    )
    .expect("resolvable policy");

    let cli_root = real_home.join(".gemini/antigravity-cli");
    assert!(policy.trees().contains(&cli_root));
    assert!(!policy.trees().contains(&real_home.join(".gemini/config")));
    for entry in ["builtin", "hooks.json", "plugins", "settings.json"] {
        assert!(
            policy.protected().contains(&cli_root.join(entry)),
            "{entry}"
        );
    }
}

#[test]
fn pi_state_protects_executable_configuration_but_not_credentials() {
    let worktree = LinkedWorktree::absolute();
    let home = tempfile::tempdir().expect("home");
    let real_home = home.path().canonicalize().expect("real home");

    let policy = policy(
        &confinement(&worktree.base.join("wt")),
        PI_STATE,
        &lookup(&[("HOME", home.path().to_str().expect("utf-8 home"))]),
    )
    .expect("resolvable policy");

    let agent = real_home.join(".pi/agent");
    assert!(policy.trees().contains(&agent));
    for entry in [
        "bin",
        "extensions",
        "mcp.json",
        "models.json",
        "settings.json",
        "trust.json",
    ] {
        assert!(policy.protected().contains(&agent.join(entry)), "{entry}");
    }
    assert!(!policy.protected().contains(&agent.join("auth.json")));
}

#[test]
fn read_only_policy_needs_no_git_and_opens_only_state_and_tmpdir() {
    let project = tempfile::tempdir().expect("project without Git");
    let home = tempfile::tempdir().expect("home");
    let temporary = tempfile::tempdir().expect("temporary");
    let real_project = project.path().canonicalize().expect("real project");
    let real_home = home.path().canonicalize().expect("real home");
    let real_temporary = temporary.path().canonicalize().expect("real temporary");

    let policy = policy(
        &read_only(project.path()),
        CODEX_STATE,
        &lookup(&[
            ("HOME", home.path().to_str().expect("utf-8 home")),
            ("TMPDIR", temporary.path().to_str().expect("utf-8 tmp")),
        ]),
    )
    .expect("resolvable policy");

    assert_eq!(policy.trees(), [real_home.join(".codex"), real_temporary]);
    assert_eq!(
        policy.protected(),
        [real_project, real_home.join(".codex/config.toml")]
    );
    assert!(policy.reopened().is_empty());
    assert!(policy.prefixes().is_empty());
}

#[test]
fn isolated_directory_policy_needs_no_git_and_leaves_the_original_closed() {
    let base = tempfile::tempdir().expect("directories without Git");
    let home = tempfile::tempdir().expect("home");
    let (copy, source) = (base.path().join("copy"), base.path().join("source"));
    for directory in [&copy, &source] {
        fs::create_dir(directory).expect("directory");
    }
    let real_copy = copy.canonicalize().expect("real copy");
    let real_home = home.path().canonicalize().expect("real home");

    let policy = policy(
        &isolated(&copy, &source),
        CODEX_STATE,
        &lookup(&[("HOME", home.path().to_str().expect("utf-8 home"))]),
    )
    .expect("resolvable policy");

    assert_eq!(
        policy.trees(),
        [real_copy.clone(), real_home.join(".codex")]
    );
    assert_eq!(
        policy.protected(),
        [real_copy.join(".git"), real_home.join(".codex/config.toml")]
    );
}

#[test]
fn read_only_policy_reopens_provider_state_inside_the_workspace() {
    let home = tempfile::tempdir().expect("home opened as the workspace");
    let real_home = home.path().canonicalize().expect("real home");

    let policy = policy(
        &read_only(home.path()),
        CLAUDE_STATE,
        &lookup(&[("HOME", home.path().to_str().expect("utf-8 home"))]),
    )
    .expect("resolvable policy");

    assert!(policy.protected().contains(&real_home));
    assert!(policy.reopened().contains(&real_home.join(".claude")));
    assert_eq!(policy.reopened_prefixes(), [real_home.join(".claude.json")]);
    assert!(
        policy
            .reprotected()
            .any(|path| path == real_home.join(".claude/settings.json"))
    );
}

#[test]
fn unresolvable_read_only_workspace_fails_the_launch() {
    let missing = tempfile::tempdir().expect("parent").path().join("gone");

    let result = command(
        Path::new("/bin/sh"),
        Some(&read_only(&missing)),
        CODEX_STATE,
        &lookup(&[("HOME", "/home")]),
    );

    assert_eq!(result.err(), Some(AgentSessionError::Failed));
}

#[test]
fn hidden_daemon_state_is_resolved_and_keeps_user_content_readable() {
    let worktree = LinkedWorktree::absolute();
    let data = tempfile::tempdir().expect("data directory");
    let real_worktree = worktree.base.join("wt");
    let confinement = confinement(&real_worktree).hiding_daemon_state(data.path().to_path_buf());
    let real_data = data.path().canonicalize().expect("real data");

    let policy = policy(&confinement, &[], &lookup(&[("HOME", "/nonexistent-home")]))
        .expect("resolvable policy");

    assert_eq!(policy.hidden(), std::slice::from_ref(&real_data));
    let readable: Vec<_> = policy.readable_trees().collect();
    for content in DAEMON_USER_CONTENT {
        assert!(
            readable.contains(&real_data.join(content).as_path()),
            "{content}"
        );
    }
}

#[test]
fn hidden_masks_cover_only_daemon_state_outside_user_content() {
    let data = tempfile::tempdir().expect("data directory");
    let root = data.path();
    for directory in [
        "worktrees/wt",
        "uploads",
        "agents/provider-images",
        "notepads/np",
        "agents/timeline",
        "hub",
    ] {
        fs::create_dir_all(root.join(directory)).expect("fixture directory");
    }
    for file in [
        "local-api.token",
        "config.json",
        "agents/timeline.sqlite3",
        "hub/shares.json",
    ] {
        fs::write(root.join(file), "secret").expect("fixture file");
    }
    let mut policy = WritePolicy::default();
    policy.hide(root.to_path_buf());
    for content in DAEMON_USER_CONTENT {
        policy.reveal_tree(root.join(content));
    }

    let masks = hidden_masks(&policy).expect("masks");
    let paths: Vec<_> = masks.iter().map(HiddenMask::path).collect();
    for hidden in [
        "local-api.token",
        "config.json",
        "agents/timeline.sqlite3",
        "hub",
        "agents/timeline",
    ] {
        assert!(paths.contains(&root.join(hidden).as_path()), "{hidden}");
    }
    for kept in ["worktrees", "uploads", "agents/provider-images", "notepads"] {
        assert!(
            !paths
                .iter()
                .any(|path| path.starts_with(root.join(kept)) || *path == root),
            "{kept}"
        );
    }
    assert!(matches!(
        masks
            .iter()
            .find(|mask| mask.path() == root.join("local-api.token"))
            .expect("token mask"),
        HiddenMask::File(_)
    ));
    assert!(matches!(
        masks
            .iter()
            .find(|mask| mask.path() == root.join("hub"))
            .expect("hub mask"),
        HiddenMask::Directory(_)
    ));
}

#[test]
fn hidden_masks_refuse_symlinks_in_masked_regions() {
    let data = tempfile::tempdir().expect("data directory");
    let root = data.path().canonicalize().expect("real data");
    fs::create_dir_all(root.join("uploads")).expect("upload directory");
    std::os::unix::fs::symlink("/etc/passwd", root.join("local-api.token")).expect("symlink");
    let mut policy = WritePolicy::default();
    policy.hide(root.clone());
    policy.reveal_tree(root.join("uploads"));

    let error = hidden_masks(&policy).expect_err("symlink rejected");
    assert_eq!(error.kind(), io::ErrorKind::Unsupported);
}
