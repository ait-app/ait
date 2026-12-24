use std::collections::BTreeMap;

use serde_json::json;

use super::*;

fn stdio() -> McpTransport {
    McpTransport::Stdio {
        command: "run".to_owned(),
        args: vec!["--token=hunter2".to_owned()],
        env: BTreeMap::from([("KEY".to_owned(), "hunter2".to_owned())]),
        cwd: Some("/work".to_owned()),
    }
}

#[test]
fn values_cover_every_expandable_string_but_no_names() {
    let transport = stdio();
    let values: Vec<_> = transport.values().collect();
    assert_eq!(values, ["run", "--token=hunter2", "hunter2", "/work"]);
    assert_eq!(transport.kind(), McpTransportKind::Stdio);
}

#[test]
fn debug_output_never_contains_values() {
    let entry = McpEntry {
        name: "server".to_owned(),
        transport: Some(stdio()),
        enabled: None,
        portable: true,
        raw: json!({"env": {"KEY": "hunter2"}}),
    };
    assert!(!format!("{entry:?} {:?}", stdio()).contains("hunter2"));
}
