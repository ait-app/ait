use secrecy::ExposeSecret;

use super::*;

#[test]
fn a_token_resolves_to_its_agent_until_it_is_dropped() {
    let tokens = AgentTokens::new();
    let first = tokens.issue("agent-a");
    let second = tokens.issue("agent-b");
    let secret = first.secret().expose_secret().to_owned();

    assert_eq!(secret.len(), TOKEN_LENGTH);
    assert!(secret.starts_with(PREFIX), "{secret}");
    assert_eq!(tokens.resolve(&secret).as_deref(), Some("agent-a"));
    assert_eq!(
        tokens.resolve(second.secret().expose_secret()).as_deref(),
        Some("agent-b")
    );

    drop(first);

    assert_eq!(tokens.resolve(&secret), None);
    assert_eq!(
        tokens.resolve(second.secret().expose_secret()).as_deref(),
        Some("agent-b")
    );
}

#[test]
fn tokens_of_one_agent_are_independent() {
    let tokens = AgentTokens::new();
    let live = tokens.issue("agent-a");
    let failed_opening = tokens.issue("agent-a");

    assert_ne!(
        live.secret().expose_secret(),
        failed_opening.secret().expose_secret()
    );
    drop(failed_opening);

    assert_eq!(
        tokens.resolve(live.secret().expose_secret()).as_deref(),
        Some("agent-a")
    );
}

#[test]
fn unknown_secrets_and_agent_identities_do_not_resolve() {
    let tokens = AgentTokens::new();
    let token = tokens.issue("agent-a");

    for presented in ["", "agent-a", &"0".repeat(TOKEN_LENGTH)] {
        assert_eq!(tokens.resolve(presented), None, "{presented:?}");
    }
    drop(token);
}

#[test]
fn debug_output_never_shows_a_secret() {
    let tokens = AgentTokens::new();
    let token = tokens.issue("agent-a");

    let shown = format!("{tokens:?} {token:?}");

    assert!(!shown.contains(token.secret().expose_secret()));
    assert!(shown.contains("issued: 1"), "{shown}");
}
