use serde_json::json;

use super::*;

#[test]
fn worktree_subcommand_is_one_name_and_defaults_only_when_absent() {
    let default = GitWorktreeSubcommand::from_config(&json!({})).unwrap();
    assert_eq!(default.as_str(), "worktree");
    for name in ["cow", "cow-v2", "custom_1.2"] {
        let config = json!({"gitWorktreeSubcommand": name});
        let command = GitWorktreeSubcommand::from_config(&config).unwrap();
        assert_eq!(command.as_str(), name);
        assert_eq!(serde_json::to_value(command).unwrap(), name);
    }
    for invalid in [
        json!(""),
        json!("git cow"),
        json!("cow\tlist"),
        json!("--help"),
        json!("../cow"),
        json!("cow;id"),
        json!(null),
        json!(42),
    ] {
        let config = json!({"gitWorktreeSubcommand": invalid});
        assert_eq!(
            GitWorktreeSubcommand::from_config(&config),
            Err(DaemonConfigStoreError::Invalid),
            "{invalid}"
        );
    }
}
