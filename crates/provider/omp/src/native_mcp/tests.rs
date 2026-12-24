use super::*;

const SOURCE: &str = r#"{
  "mcpServers": {
    "a": { "command": "x", "timeout": 5 },
    "b": { "command": "y", "enabled": false }
  },
  "disabledServers": ["a", "project-only"],
  "enabledServers": ["b"]
}
"#;

fn omp() -> OmpServers {
    OmpServers::new(PathBuf::from("/nonexistent"))
}

fn enabled(source: &str, name: &str) -> Option<bool> {
    omp()
        .entries(Some(source))
        .unwrap()
        .into_iter()
        .find(|entry| entry.name == name)
        .unwrap()
        .enabled
}

fn edit(source: &str, name: &str, edit: McpEdit<'_>) -> serde_json::Value {
    serde_json::from_str(&omp().edit(Some(source), name, edit).unwrap()).unwrap()
}

#[test]
fn the_name_lists_override_each_entrys_flag() {
    assert_eq!(enabled(SOURCE, "a"), Some(false));
    assert_eq!(enabled(SOURCE, "b"), Some(true));
}

#[test]
fn enabling_and_disabling_keep_flag_and_lists_in_step() {
    let value = edit(SOURCE, "a", McpEdit::SetEnabled(true));
    assert_eq!(
        value["disabledServers"],
        serde_json::json!(["project-only"])
    );
    assert_eq!(value["mcpServers"]["a"]["timeout"], 5);

    let value = edit(SOURCE, "b", McpEdit::SetEnabled(false));
    assert_eq!(value["mcpServers"]["b"]["enabled"], false);
    assert_eq!(
        value["disabledServers"],
        serde_json::json!(["a", "project-only", "b"])
    );
    assert_eq!(value["enabledServers"], serde_json::json!([]));
}

#[test]
fn removing_and_recreating_clear_the_name_from_the_lists() {
    let value = edit(SOURCE, "a", McpEdit::Remove);
    assert_eq!(
        value["disabledServers"],
        serde_json::json!(["project-only"])
    );

    let transport = omp().entries(Some(SOURCE)).unwrap()[0]
        .transport
        .clone()
        .unwrap();
    let value = edit(SOURCE, "project-only", McpEdit::Upsert(&transport));
    assert_eq!(value["disabledServers"], serde_json::json!(["a"]));
    // Editing an entry leaves its listing alone.
    let value = edit(SOURCE, "a", McpEdit::Upsert(&transport));
    assert_eq!(
        value["disabledServers"],
        serde_json::json!(["a", "project-only"])
    );
}

#[test]
fn a_list_of_the_wrong_shape_is_unreadable() {
    let source = r#"{"mcpServers":{"a":{"command":"x"}},"disabledServers":"a"}"#;
    assert_eq!(omp().entries(Some(source)), Err(McpUnreadable));
    assert!(omp().edit(Some(source), "a", McpEdit::Remove).is_err());
}
