use super::*;

#[test]
fn scans_user_definitions_without_touching_sources_or_loading_project_entries() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    fs::create_dir_all(root.join(".config/opencode")).unwrap();
    fs::create_dir(root.join(".codex")).unwrap();
    let claude = r#"{
        "mcpServers":{
            "docs":{"command":"docs","args":["--offline"],"env":{"MODE":"test"}},
            "api":{"type":"http","url":"https://example.test","headers":{"X-Mode":"test"}}
        },
        "projects":{"/ignored":{"mcpServers":{"projectOnly":{"command":"ignore"}}}}
    }"#;
    let open = r#"{
        // OpenCode 2
        "mcp":{"servers":{
            "docs":{"type":"local","command":["npx","some name",],
                "environment":{"MODE":"{env:MODE}"},},
            "api":{"type":"remote","oauth":false,"url":"https://example.test/a/*b*/",
                "headers":{"X-Mode":"prefix {env:MODE} suffix"}},
        }, /* trailing comma */ },
    }"#;
    let codex = r#"
        [mcp_servers.api]
        url = 'https://example.test'
        required = false
        disabled_tools = []
        http_headers = { Static = 'a' }
        env_http_headers = { Dynamic = "MODE" }
        bearer_token_env_var = "MODE"
        [mcp_servers.docs]
        command = 'docs'
        env = { LANG = 'en' }
        args = ['-v']
        env_vars = ['MODE', {name = 'FOO', source = 'local'}]
    "#;
    let fixtures = [
        (".claude.json", claude),
        (".config/opencode/opencode.jsonc", open),
        (".codex/config.toml", codex),
    ];
    for (path, contents) in fixtures {
        fs::write(root.join(path), contents).unwrap();
    }

    let result = scan_with(Some(root), &|key| match key {
        "MODE" => Some("test".into()),
        "FOO" => Some("bar".into()),
        _ => None,
    });
    assert!(result.issues.is_empty(), "{:?}", result.issues);
    assert_eq!(result.candidates.len(), 6);
    let config = |source: &str, name: &str| {
        &result
            .candidates
            .iter()
            .find(|item| item.source == source && item.name == name)
            .unwrap()
            .config
    };
    assert_eq!(config("claude", "docs")["type"], "stdio");
    assert_eq!(config("claude", "api")["headers"]["X-Mode"], "test");
    assert_eq!(
        config("opencode", "docs"),
        &json!({
            "type":"stdio","command":"npx","args":["some name"],"env":{"MODE":"test"}
        })
    );
    assert_eq!(
        config("opencode", "api"),
        &json!({
            "type":"http","url":"https://example.test/a/*b*/",
            "headers":{"X-Mode":"prefix test suffix"}
        })
    );
    assert_eq!(
        config("codex", "api")["headers"],
        json!({
            "Static":"a","Dynamic":"test","Authorization":"Bearer test"
        })
    );
    assert_eq!(
        config("codex", "docs")["env"],
        json!({
            "LANG":"en","MODE":"test","FOO":"bar"
        })
    );
    for (path, contents) in fixtures {
        assert_eq!(fs::read_to_string(root.join(path)).unwrap(), contents);
    }
}

#[test]
fn honors_custom_locations_and_disabled_overrides() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    fs::create_dir(root.join("opencode")).unwrap();
    fs::write(
        root.join("opencode/opencode.json"),
        r#"{
        "mcp":{"fromXdg":{"type":"local","command":["run"]}}
    }"#,
    )
    .unwrap();
    fs::write(
        root.join("opencode.jsonc"),
        r#"{
        "mcp":{"example":{"type":"local","command":["echo","a\"//b"]}}
    }"#,
    )
    .unwrap();
    fs::write(
        root.join("custom.json"),
        r#"{
        "mcp":{"fromXdg":{"enabled":false}}
    }"#,
    )
    .unwrap();
    fs::write(
        root.join("config.toml"),
        "[mcp_servers.docs]\ncommand='docs'",
    )
    .unwrap();
    fs::write(
        root.join(".claude.json"),
        r#"{"mcpServers":{"a":{"command":"a"}}}"#,
    )
    .unwrap();

    let result = scan_with(Some(&root.join("home")), &|key| match key {
        "XDG_CONFIG_HOME" | "OPENCODE_CONFIG_DIR" | "CODEX_HOME" | "CLAUDE_CONFIG_DIR" => {
            Some(root.display().to_string())
        }
        "OPENCODE_CONFIG" => Some(root.join("custom.json").display().to_string()),
        _ => None,
    });
    assert_eq!(result.candidates.len(), 3);
    assert_eq!(result.candidates[0].config["args"], json!(["a\"//b"]));
    assert_eq!(result.issues, ["opencode / fromXdg: server disabled"]);
}

#[test]
fn configuration_errors_stay_local_and_diagnostics_exclude_values_and_paths() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    fs::create_dir_all(root.join(".config/opencode")).unwrap();
    fs::create_dir(root.join(".codex")).unwrap();
    fs::write(root.join(".codex/config.toml"), "private = [").unwrap();
    fs::write(
        root.join(".claude.json"),
        r#"{"mcpServers":{
        "supported":{"command":"run"},
        "private/key":{"type":"http","url":"private","headersHelper":"private"},
        "unsupported":{"type":"sse","url":"private"},
        "dynamic":{"command":"run","env":{"X":"${PRIVATE}"}}
    }}"#,
    )
    .unwrap();
    fs::write(root.join(".config/opencode/opencode.jsonc"), "{} /*private").unwrap();

    let result = scan_with(Some(root), &|_| None);
    assert_eq!(result.candidates.len(), 1);
    assert_eq!(result.candidates[0].name, "supported");
    assert_eq!(result.issues.len(), 5);
    let messages = result.issues.join("\n");
    assert!(!messages.contains("private"));
    assert!(!messages.contains(&root.display().to_string()));
}

#[test]
fn skips_restricted_or_disabled_servers_and_unresolved_secrets() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    fs::create_dir_all(root.join(".config/opencode")).unwrap();
    fs::create_dir(root.join(".codex")).unwrap();
    fs::write(
        root.join(".config/opencode/opencode.json"),
        r#"{
        "mcp":{"servers":{
            "tools":{"type":"local","command":["run"]},
            "deny":{"type":"local","command":["run"]},
            "off":{"type":"local","command":["run"],"disabled":true},
            "file":{"type":"remote","url":"{file:/ignored}"},
            "missing":{"type":"remote","url":"https://example.test/{env:MISSING}"},
            "creds":{"type":"local","command":["run"],"environment":{"KEY":"{env:AIT_LOCAL}"}},
            "badHost":{"type":"remote","url":"https://{env:PRIVATE}.example.test/"},
            "badProgram":{"type":"local","command":["{env:PRIVATE}"]}
        }},
        "tools":{"tools_*":false},
        "permissions":[{"action":"deny_write","effect":"deny","resource":"*"}]
    }"#,
    )
    .unwrap();
    fs::write(
        root.join(".codex/config.toml"),
        r"
        [mcp_servers.restricted]
        command='run'
        enabled_tools=['read']
        [mcp_servers.none]
        command='run'
        enabled=false
        [mcp_servers.remote]
        url='https://example.test'
        bearer_token_env_var='MISSING'
        [mcp_servers.helper]
        url='https://example.test'
        http_headers_helper='run'
    ",
    )
    .unwrap();

    let result = scan_with(Some(root), &|key| {
        matches!(key, "AIT_LOCAL" | "PRIVATE").then(|| "example".into())
    });
    assert!(result.candidates.is_empty());
    assert_eq!(result.issues.len(), 12);
}

#[test]
fn no_home_or_oversized_files_do_not_fall_back_to_current_directory() {
    let home = tempfile::tempdir().unwrap();
    let root = home.path();
    assert!(scan_with(Some(root), &|_| None).issues.is_empty());
    assert_eq!(scan_with(None, &|_| None).issues.len(), 1);
    let file = File::create(root.join(".claude.json")).unwrap();
    file.set_len(MAX_BYTES + 1).unwrap();
    let result = scan_with(Some(root), &|_| None);
    assert_eq!(
        result.issues,
        ["claude: configuration exceeds import limits"]
    );
}
