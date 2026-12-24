use std::collections::BTreeMap;
use std::ffi::OsString;

use super::*;

const SOURCE: &str = r#"# my settings
model = "m"

[mcp_servers.other] # keep me
command = "keep"
startup_timeout_sec = 30

[mcp_servers.target]
command = "old" # the binary
args = ["a"]
env = { A = "1", B = "2" }
default_tools_approval_mode = "approve"

[profiles.p]
model = "n"
"#;

fn codex() -> CodexServers {
    CodexServers {
        home: PathBuf::from("/nonexistent"),
    }
}

fn entry(source: &str, name: &str) -> McpEntry {
    codex()
        .entries(Some(source))
        .unwrap()
        .into_iter()
        .find(|entry| entry.name == name)
        .unwrap()
}

fn edit(source: Option<&str>, name: &str, edit: McpEdit<'_>) -> String {
    codex().edit(source, name, edit).unwrap()
}

#[test]
fn the_home_follows_codex_home() {
    let lookup = |name: &str| match name {
        "CODEX_HOME" => Some(OsString::from("/elsewhere")),
        "HOME" => Some(OsString::from("/home/u")),
        _ => None,
    };
    let servers = native_mcp(lookup).unwrap();
    assert_eq!(servers.files(), [PathBuf::from("/elsewhere/config.toml")]);
    let servers = native_mcp(|name| (name == "HOME").then(|| "/home/u".into())).unwrap();
    assert_eq!(
        servers.files(),
        [PathBuf::from("/home/u/.codex/config.toml")]
    );
    assert!(native_mcp(|_| None).is_none());
}

#[test]
fn an_unchanged_transport_leaves_the_file_as_it_was() {
    let transport = entry(SOURCE, "target").transport.unwrap();
    assert_eq!(
        edit(Some(SOURCE), "target", McpEdit::Upsert(&transport)),
        SOURCE
    );
}

#[test]
fn edits_keep_comments_and_native_options() {
    let transport = McpTransport::Stdio {
        command: "new".to_owned(),
        args: vec!["a".to_owned()],
        env: BTreeMap::from([("B".to_owned(), "3".to_owned())]),
        cwd: Some("/w".to_owned()),
    };
    let edited = edit(Some(SOURCE), "target", McpEdit::Upsert(&transport));
    assert!(edited.starts_with("# my settings\n"));
    assert!(edited.contains("[mcp_servers.other] # keep me"));
    assert!(edited.contains("command = \"new\" # the binary"));
    assert!(edited.contains("default_tools_approval_mode = \"approve\""));
    assert!(edited.contains("[profiles.p]\nmodel = \"n\""));
    assert_eq!(entry(&edited, "target").transport, Some(transport));

    let disabled = edit(Some(SOURCE), "target", McpEdit::SetEnabled(false));
    assert_eq!(entry(&disabled, "target").enabled, Some(false));
    let enabled = edit(Some(&disabled), "target", McpEdit::SetEnabled(true));
    assert_eq!(entry(&enabled, "target").enabled, Some(true));
    assert_eq!(
        edit(Some(SOURCE), "target", McpEdit::SetEnabled(true)),
        SOURCE
    );

    let removed = edit(Some(SOURCE), "target", McpEdit::Remove);
    assert_eq!(codex().entries(Some(&removed)).unwrap().len(), 1);
    assert!(removed.contains("[profiles.p]"));
}

#[test]
fn new_entries_are_readable_in_every_layout() {
    let transport = McpTransport::Remote {
        sse: false,
        url: "https://x.test".to_owned(),
        headers: BTreeMap::from([("Authorization".to_owned(), "t".to_owned())]),
    };
    for source in [
        None,
        Some(SOURCE),
        Some("mcp_servers = { a = { command = \"a\" } }\n"),
    ] {
        let edited = edit(source, "new", McpEdit::Upsert(&transport));
        let added = entry(&edited, "new");
        assert_eq!(added.transport.as_ref(), Some(&transport), "{edited}");
        assert!(added.enabled.is_none() && added.portable);
    }
    let inline = "mcp_servers = { a = { command = \"a\" } }\n";
    let disabled = edit(Some(inline), "a", McpEdit::SetEnabled(false));
    assert_eq!(entry(&disabled, "a").enabled, Some(false));
    assert!(edit(None, "new", McpEdit::Upsert(&transport)).starts_with("[mcp_servers.new]"));
}

#[test]
fn credentials_from_the_environment_are_not_portable() {
    for field in [
        "bearer_token_env_var = \"T\"",
        "env_http_headers = { A = \"T\" }",
        "env_vars = [\"T\"]",
    ] {
        let source = format!("[mcp_servers.a]\nurl = \"https://x.test\"\n{field}\n");
        assert!(!entry(&source, "a").portable, "{field}");
    }
    assert!(
        entry("[mcp_servers.a]\ncommand = \"x\"\n", "a")
            .transport
            .is_some()
    );
    assert!(
        entry("[mcp_servers.a]\nenabled = false\n", "a")
            .transport
            .is_none()
    );
}

#[test]
fn unexpected_shapes_are_never_edited() {
    for source in [
        "[broken",
        "mcp_servers = 3\n",
        "mcp_servers = []\n",
        "[mcp_servers]\na = 1\n",
    ] {
        assert_eq!(
            codex().entries(Some(source)),
            Err(McpUnreadable),
            "{source}"
        );
        assert!(codex().edit(Some(source), "a", McpEdit::Remove).is_err());
    }
}

#[test]
fn changing_the_kind_drops_the_keys_only_the_old_kind_accepts() {
    let remote = r#"[mcp_servers.a]
url = "https://x.test"
bearer_token_env_var = "T"
env_http_headers = { A = "T" }
http_headers = { B = "v" }
oauth = { client_id = "c" }
oauth_resource = "https://r.test"
auth = "oauth"
scopes = ["s"]
enabled = false
tool_timeout_sec = 3
"#;
    let stdio = McpTransport::Stdio {
        command: "run".to_owned(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: None,
    };
    let edited = edit(Some(remote), "a", McpEdit::Upsert(&stdio));
    assert_eq!(
        edited,
        "[mcp_servers.a]\nenabled = false\ntool_timeout_sec = 3\ncommand = \"run\"\n"
    );

    let process = r#"[mcp_servers.a]
command = "run"
args = ["x"]
env = { K = "v" }
env_vars = ["T"]
cwd = "/w"
startup_timeout_sec = 3
"#;
    let remote = McpTransport::Remote {
        sse: false,
        url: "https://x.test".to_owned(),
        headers: BTreeMap::new(),
    };
    let edited = edit(Some(process), "a", McpEdit::Upsert(&remote));
    assert_eq!(
        edited,
        "[mcp_servers.a]\nstartup_timeout_sec = 3\nurl = \"https://x.test\"\n"
    );
}

#[test]
fn removing_a_server_keeps_the_comments_above_it() {
    let source = "# file header\n\n[mcp_servers.a]\ncommand = \"a\"\n# inside a\n\n# about b\n\
                  [mcp_servers.b]\ncommand = \"b\"\n\n# [mcp_servers.old]\n# command = \"o\"\n\n\
                  [mcp_servers.c]\ncommand = \"c\"\n[mcp_servers.c.env]\nK = \"v\"\n";
    let removed = edit(Some(source), "a", McpEdit::Remove);
    assert!(removed.starts_with("# file header\n"), "{removed}");
    assert!(removed.contains("# about b\n[mcp_servers.b]"), "{removed}");

    let removed = edit(Some(source), "c", McpEdit::Remove);
    assert!(removed.contains("# command = \"o\""), "{removed}");
    assert!(!removed.contains("K = "), "{removed}");

    let removed = edit(Some(source), "b", McpEdit::Remove);
    assert!(removed.contains("# about b"), "{removed}");
    assert!(
        removed.contains("# command = \"o\"\n\n[mcp_servers.c]"),
        "{removed}"
    );

    let inline = "[mcp_servers]\n# about a\na = { command = \"a\" }\nb = { command = \"b\" }\n";
    let removed = edit(Some(inline), "a", McpEdit::Remove);
    assert!(removed.contains("# about a\nb ="), "{removed}");
    let removed = edit(Some(inline), "b", McpEdit::Remove);
    assert!(removed.contains("# about a\na ="), "{removed}");
}

#[test]
fn line_endings_and_the_byte_order_mark_survive_edits() {
    let source = "\u{feff}# top\r\n[mcp_servers.a]\r\ncommand = \"a\"\r\n";
    let disabled = edit(Some(source), "a", McpEdit::SetEnabled(false));
    assert_eq!(disabled, format!("{source}enabled = false\r\n"));
    assert_eq!(entry(&disabled, "a").enabled, Some(false));
}

#[test]
fn values_that_span_lines_survive_every_line_ending() {
    let key = "-----BEGIN-----\nab\"c\\\u{7f}\r\nd\n-----END-----";
    let transport = McpTransport::Stdio {
        command: "run".to_owned(),
        args: vec!["a\nb".to_owned()],
        env: BTreeMap::from([("KEY".to_owned(), key.to_owned())]),
        cwd: None,
    };
    for source in ["# top\n", "# top\r\n", "# top\r\nmodel = \"m\"\n"] {
        let edited = edit(Some(source), "a", McpEdit::Upsert(&transport));
        // Read as Codex does, without this module's own handling of line endings.
        let read: toml::Table = edited.parse().unwrap();
        let server = &read["mcp_servers"]["a"];
        assert_eq!(server["env"]["KEY"].as_str(), Some(key), "{edited:?}");
        assert_eq!(server["args"][0].as_str(), Some("a\nb"), "{edited:?}");
    }

    // A string the user wrote across lines, in a file with both endings.
    let source = "k = \"\"\"a\nb\r\nc\"\"\"\r\n[mcp_servers.a]\r\ncommand = \"a\"\r\n";
    let before: toml::Table = source.parse().unwrap();
    let edited = edit(Some(source), "a", McpEdit::SetEnabled(false));
    let after: toml::Table = edited.parse().unwrap();
    assert_eq!(after["k"], before["k"], "{edited:?}");
}
