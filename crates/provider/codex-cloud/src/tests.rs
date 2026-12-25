//! Offline Cloud contract tests. No network, credentials, or real Cloud tasks.

use super::*;
use serde_json::json;

#[test]
fn github_only_returns_clean_owner_and_repo_pairs() {
    for origin in [
        "https://user:ignored@github.com/Owner/Api.git?ignored",
        "git@github.com:Owner/Api.git",
        "ssh://git@ssh.github.com:443/Owner/Api/",
        "ssh://git@github.com/Owner/Api",
    ] {
        assert_eq!(repositories::github(origin).as_deref(), Some("owner/api"));
    }
    for origin in [
        "https://github.com.example/owner/api",
        "github.com/owner/api",
        "https://github.com/owner/api/sub",
        "git@github.com:owner/\ncommand",
        "git@gitlab.com:owner/api.git",
        "https://github.com/owner/%20",
    ] {
        assert_eq!(repositories::github(origin), None, "{origin}");
    }
}

#[test]
fn unsupported_configuration_fails_closed() {
    for id in [
        json!("--env"),
        json!("a b"),
        json!(""),
        json!("__enter__"),
        json!(false),
    ] {
        let config = StoredAgentConfig {
            feature_values: Some([("environmentId".to_owned(), id)].into()),
            ..StoredAgentConfig::default()
        };
        assert_eq!(config::validate(&config), Err(AgentSessionError::Rejected));
    }
    assert!(
        config::validate(&StoredAgentConfig {
            system_prompt: Some("not applied".to_owned()),
            ..StoredAgentConfig::default()
        })
        .is_err()
    );
    assert!(
        config::details(false).models[0]
            .get("thinkingOptions")
            .is_none()
    );
    assert_eq!(
        config::details(true).models[0]["thinkingOptions"][2]["id"],
        "high"
    );
}

#[cfg(unix)]
mod cli;
