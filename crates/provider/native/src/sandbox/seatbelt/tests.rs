use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use super::*;

fn policy() -> WritePolicy {
    let mut policy = WritePolicy::worktree(
        Path::new("/Users/dev/wt"),
        Path::new("/Users/dev/repo/.git/worktrees/wt"),
        Path::new("/Users/dev/repo/.git"),
    );
    policy.allow_tree(PathBuf::from("/Users/dev/.codex"));
    policy.allow_prefix(PathBuf::from("/Users/dev/.claude.json"));
    policy.protect(PathBuf::from("/Users/dev/.codex/config.toml"));
    policy
}

#[test]
fn profile_denies_only_writes_and_lists_every_allowance() {
    let profile = profile(&policy()).expect("renderable policy");

    assert!(profile.starts_with("(version 1)\n(allow default)\n(deny file-write*)\n"));
    for rule in [
        "(subpath \"/private/tmp\")",
        "(subpath \"/private/var/folders\")",
        "(literal \"/dev/null\")",
        "(regex #\"^/dev/tty\")",
        "(regex #\"^/dev/fd/\")",
        "(subpath \"/Users/dev/wt\")",
        "(subpath \"/Users/dev/repo/.git\")",
        "(subpath \"/Users/dev/.codex\")",
        "(prefix \"/Users/dev/.claude.json\")",
    ] {
        assert!(profile.contains(rule), "missing {rule} in {profile}");
    }
    assert!(!profile.contains("(deny default)"));
}

#[test]
fn protected_paths_are_denied_after_the_allowances() {
    let profile = profile(&policy()).expect("renderable policy");

    let allowances = profile.find("(allow file-write*").expect("allow block");
    let protections = profile
        .find("(deny file-write*\n")
        .expect("protection block");
    assert!(protections > allowances);
    let protected = &profile[protections..];
    for path in [
        "/Users/dev/wt/.git",
        "/Users/dev/repo/.git/config",
        "/Users/dev/repo/.git/hooks",
        "/Users/dev/repo/.git/config.worktree",
        "/Users/dev/repo/.git/worktrees",
        "/Users/dev/repo/.git/modules",
        "/Users/dev/repo/.git/worktrees/wt/config.worktree",
        "/Users/dev/repo/.git/worktrees/wt/commondir",
        "/Users/dev/.codex/config.toml",
    ] {
        assert!(
            protected.contains(&format!("(subpath \"{path}\")")),
            "missing protection {path}"
        );
    }
}

#[test]
fn reopened_git_directory_is_allowed_then_its_pointers_denied_again() {
    let profile = profile(&policy()).expect("renderable policy");

    assert!(profile.ends_with(
        "(allow file-write*\n    (subpath \"/Users/dev/repo/.git/worktrees/wt\"))\n\
         (deny file-write*\n    \
         (subpath \"/Users/dev/repo/.git/worktrees/wt/config.worktree\")\n    \
         (subpath \"/Users/dev/repo/.git/worktrees/wt/commondir\"))\n"
    ));
}

#[test]
fn profile_without_protections_has_no_trailing_deny_block() {
    let mut policy = WritePolicy::default();
    policy.allow_tree(PathBuf::from("/Users/dev/wt"));

    let profile = profile(&policy).expect("renderable policy");

    assert_eq!(profile.matches("(deny file-write*").count(), 1);
}

#[test]
fn quotes_and_backslashes_are_escaped_inside_string_literals() {
    let mut policy = WritePolicy::default();
    policy.allow_tree(PathBuf::from(r#"/Users/dev/we"ird\dir"#));

    let profile = profile(&policy).expect("renderable policy");

    assert!(profile.contains(r#"(subpath "/Users/dev/we\"ird\\dir")"#));
}

#[test]
fn control_characters_are_rejected() {
    let mut policy = WritePolicy::default();
    policy.allow_tree(PathBuf::from(
        "/Users/dev/evil\")\n(allow file-write* (subpath \"/",
    ));

    assert_eq!(profile(&policy), Err(ProfileError::ControlCharacter));
}

#[test]
fn non_utf8_paths_are_rejected() {
    let mut policy = WritePolicy::default();
    policy.protect(PathBuf::from(OsStr::from_bytes(b"/Users/dev/\xff")));

    assert_eq!(profile(&policy), Err(ProfileError::NotUtf8));
}

#[test]
fn command_prepends_sandbox_exec_with_the_inline_profile() {
    let policy = policy();

    let command = command(OsStr::new("/opt/homebrew/bin/codex"), &policy).expect("command");

    let command = command.as_std();
    assert_eq!(command.get_program(), SANDBOX_EXEC);
    let arguments: Vec<&OsStr> = command.get_args().collect();
    assert_eq!(arguments.len(), 3);
    assert_eq!(arguments[0], "-p");
    assert_eq!(
        arguments[1],
        OsStr::new(&profile(&policy).expect("renderable policy"))
    );
    assert_eq!(arguments[2], "/opt/homebrew/bin/codex");
}

#[test]
fn unrenderable_policy_fails_the_launch() {
    let mut policy = WritePolicy::default();
    policy.allow_tree(PathBuf::from("/Users/dev/\u{7}"));

    assert_eq!(
        command(OsStr::new("/bin/sh"), &policy).err(),
        Some(AgentSessionError::Failed)
    );
}

#[test]
fn read_only_root_is_denied_and_state_inside_it_reopened_with_its_protections() {
    let mut policy = WritePolicy::read_only(Path::new("/Users/dev"));
    policy.protect(PathBuf::from("/Users/dev/.claude/settings.json"));
    policy.allow_tree(PathBuf::from("/Users/dev/.claude"));
    policy.allow_prefix(PathBuf::from("/Users/dev/.claude.json"));
    policy.allow_tree(PathBuf::from("/private/var/folders/xx/T"));

    let profile = profile(&policy).expect("renderable policy");

    assert!(profile.ends_with(
        "(deny file-write*\n    (subpath \"/Users/dev\")\n    \
         (subpath \"/Users/dev/.claude/settings.json\")\n    \
         (literal \"/Users\"))\n\
         (allow file-write*\n    (subpath \"/Users/dev/.claude\")\n    \
         (prefix \"/Users/dev/.claude.json\"))\n\
         (deny file-write*\n    (subpath \"/Users/dev/.claude/settings.json\"))\n"
    ));
}

#[test]
fn read_only_root_outside_every_allowance_needs_no_reopening() {
    let mut policy = WritePolicy::read_only(Path::new("/Users/dev/project"));
    policy.allow_tree(PathBuf::from("/Users/dev/.codex"));

    let profile = profile(&policy).expect("renderable policy");

    assert!(profile.ends_with(
        "    (subpath \"/Users/dev/.codex\"))\n\
         (deny file-write*\n    (subpath \"/Users/dev/project\")\n    \
         (literal \"/Users/dev\")\n    (literal \"/Users\"))\n"
    ));
}

#[test]
fn only_a_read_only_root_has_its_ancestors_denied() {
    let worktree = profile(&policy()).expect("renderable policy");
    let mut sealed = WritePolicy::read_only(Path::new("/private/tmp/a/project"));
    sealed.allow_tree(PathBuf::from("/private/tmp/a/project/.codex"));

    let sealed = profile(&sealed).expect("renderable policy");

    assert!(!worktree.contains("(literal \"/Users"));
    let protections = sealed
        .find("(deny file-write*\n")
        .expect("protection block");
    let reopening = sealed.rfind("(allow file-write*").expect("reopening block");
    let denied = &sealed[protections..reopening];
    for ancestor in ["/private/tmp/a", "/private/tmp", "/private"] {
        assert!(
            denied.contains(&format!("(literal \"{ancestor}\")")),
            "missing ancestor {ancestor} in {sealed}"
        );
    }
    assert!(!sealed.contains("(literal \"/\")"));
}

#[test]
fn hidden_trees_deny_reads_then_allow_revealed_entries() {
    let mut policy = WritePolicy::default();
    policy.allow_tree(PathBuf::from("/Users/dev/wt"));
    policy.hide(PathBuf::from("/Users/dev/.ait"));
    policy.reveal_tree(PathBuf::from("/Users/dev/.ait/uploads"));
    policy.reveal_file(PathBuf::from("/Users/dev/.ait/readable.json"));

    let profile = profile(&policy).expect("renderable policy");

    let deny = profile
        .rfind("(deny file-read*")
        .expect("read denial block");
    let allow = profile
        .rfind("(allow file-read*")
        .expect("read allowance block");
    assert!(allow > deny, "{profile}");
    let denied = &profile[deny..allow];
    assert!(
        denied.contains("(subpath \"/Users/dev/.ait\")"),
        "{profile}"
    );
    let allowed = &profile[allow..];
    assert!(
        allowed.contains("(subpath \"/Users/dev/.ait/uploads\")"),
        "{profile}"
    );
    assert!(
        allowed.contains("(literal \"/Users/dev/.ait/readable.json\")"),
        "{profile}"
    );
}

#[test]
fn policy_without_hidden_trees_has_no_read_rules() {
    let profile = profile(&policy()).expect("renderable policy");

    assert!(!profile.contains("file-read*"));
}
