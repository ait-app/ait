use std::process::Command;

use secrecy::ExposeSecret;

use super::*;

const CREDENTIAL_VARIABLE: &str = "AIT_SERVER_CREDENTIAL_DAEMON_COVERAGE_TEST";
const CHILD_CASE: &str = "AIT_DAEMON_TEST_BOT_CASE";

fn credentials_at(root: &Path) -> HostCredentials {
    HostCredentials {
        secrets: SecretFiles::new(root.join("credentials")),
        github_keys: root.join("github-keys"),
    }
}

/// Credentials for cases that only resolve environment references and never touch the files.
fn environment() -> HostCredentials {
    credentials_at(Path::new("/nonexistent"))
}

#[test]
fn stored_credentials_round_trip_and_are_scoped_to_their_channel() {
    let root = tempfile::tempdir().unwrap();
    let credentials = credentials_at(root.path());
    let channel = ChannelId::generate();
    let stored = |id: ChannelId| {
        let name = id.to_string().replace('-', "").to_ascii_uppercase();
        format!("env:AIT_SERVER_CREDENTIAL_STORED_{name}")
    };
    let reference = stored(channel);

    assert_eq!(
        credentials.resolve(&reference).unwrap_err(),
        ErrorCode::BotIo
    );
    credentials
        .store(channel, &SecretString::from("stored-secret"))
        .unwrap();
    assert_eq!(
        credentials.resolve(&reference).unwrap().expose_secret(),
        "stored-secret"
    );
    assert_eq!(
        credentials
            .resolve(&stored(ChannelId::generate()))
            .unwrap_err(),
        ErrorCode::BotIo
    );

    credentials.delete(channel).unwrap();
    assert_eq!(
        credentials.resolve(&reference).unwrap_err(),
        ErrorCode::BotIo
    );
    assert_eq!(
        credentials.resolve("store:../../etc/passwd").unwrap_err(),
        ErrorCode::InvalidMessage
    );
}

#[test]
fn environment_credentials_validate_references_and_bound_secret_values() {
    if let Ok(case) = std::env::var(CHILD_CASE) {
        let result = environment().resolve(&format!("env:{CREDENTIAL_VARIABLE}"));
        if case == "valid" {
            let secret = result.unwrap();
            assert_eq!(secret.expose_secret(), "fixture.bot.credential");
            assert!(!format!("{secret:?}").contains("fixture.bot.credential"));
        } else {
            assert_eq!(result.unwrap_err(), ErrorCode::BotIo);
        }
        return;
    }
    for reference in ["", "file:credentials", "env:", "env:bad-name"] {
        assert_eq!(
            environment().resolve(reference).unwrap_err(),
            ErrorCode::InvalidMessage
        );
    }
    for (case, value) in [
        ("valid", Some("fixture.bot.credential".to_owned())),
        ("missing", None),
        ("empty", Some(String::new())),
        ("oversized", Some("x".repeat(4097))),
        ("control", Some("fixture\ncredential".to_owned())),
    ] {
        let mut child = Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "host::bot::tests::environment_credentials_validate_references_and_bound_secret_values",
            ])
            .env(CHILD_CASE, case)
            .env_remove(CREDENTIAL_VARIABLE);
        if let Some(value) = value {
            child.env(CREDENTIAL_VARIABLE, value);
        }
        let output = child.output().unwrap();
        assert!(
            output.status.success(),
            "case {case}: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
fn environment_keys_keep_their_line_breaks_but_not_other_controls() {
    const KEY: &str =
        "-----BEGIN RSA PRIVATE KEY-----\r\nMIIB\nOgIB\n-----END RSA PRIVATE KEY-----\n";
    if let Ok(case) = std::env::var(CHILD_CASE) {
        let reference = format!("env:{CREDENTIAL_VARIABLE}");
        let key = environment().resolve_key(&reference);
        if case == "pem" {
            assert_eq!(key.unwrap().expose_secret(), KEY);
            // Ordinary credentials still refuse line breaks.
            assert_eq!(
                environment().resolve(&reference).unwrap_err(),
                ErrorCode::BotIo
            );
        } else {
            assert_eq!(key.unwrap_err(), ErrorCode::BotIo);
        }
        return;
    }
    assert_eq!(
        environment().resolve_key("env:bad-name").unwrap_err(),
        ErrorCode::InvalidMessage
    );
    for (case, value) in [
        ("pem", KEY.to_owned()),
        ("blank", "\n\n".to_owned()),
        ("tab", "key\twith tab".to_owned()),
        ("oversized", "x".repeat(16 * 1024 + 1)),
    ] {
        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "host::bot::tests::environment_keys_keep_their_line_breaks_but_not_other_controls",
            ])
            .env(CHILD_CASE, case)
            .env(CREDENTIAL_VARIABLE, value)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "case {case}: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[tokio::test]
async fn startup_ignores_and_discards_malformed_legacy_store_root() {
    let root = tempfile::tempdir().unwrap();
    let legacy = root.path().join("bots");
    std::fs::create_dir_all(legacy.join("conversations")).unwrap();
    std::fs::write(legacy.join("catalog.json"), "{not json").unwrap();
    std::fs::write(legacy.join("conversations/truncated.json"), "{\"id\"").unwrap();
    let server = crate::host::Server::bind(crate::host::tests::config(root.path()))
        .await
        .unwrap();
    for _ in 0..100 {
        if !legacy.exists() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!legacy.exists(), "legacy Bot store must be discarded");
    server.api.begin_shutdown();
    server.api.wait_closed().await;
}

#[test]
fn github_keys_have_their_own_storage_and_lifecycle() {
    let root = tempfile::tempdir().unwrap();
    let credentials = credentials_at(root.path());
    let channel = ChannelId::generate();
    let version = ChannelId::generate();
    let compact = |id: ChannelId| id.to_string().replace('-', "").to_ascii_uppercase();
    let reference = format!(
        "env:AIT_SERVER_CREDENTIAL_GITHUB_KEY_{}_{}",
        compact(channel),
        compact(version)
    );
    let key = format!("test key\n{}", "A".repeat(5000));
    credentials
        .store(channel, &SecretString::from("webhook-secret"))
        .unwrap();
    credentials
        .store_github_key(channel, version, &SecretString::from(key.clone()))
        .unwrap();
    assert_eq!(
        credentials.resolve_key(&reference).unwrap().expose_secret(),
        key
    );
    assert_eq!(credentials.secrets.load(channel).unwrap(), "webhook-secret");

    credentials.delete(channel).unwrap();
    assert!(credentials.resolve_key(&reference).is_err());
    assert!(credentials.secrets.load(channel).is_err());
}
