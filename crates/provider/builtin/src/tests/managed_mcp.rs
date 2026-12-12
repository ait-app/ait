use super::*;

#[test]
fn managed_server_transports_follow_the_registered_adapters() {
    let root = tempfile::tempdir().unwrap();
    let providers = configured(root.path(), |_| None);
    for stdio in [true, false] {
        let mut actual = providers.managed_mcp_providers(stdio);
        actual.sort_unstable();
        let expected: Vec<_> = BUILT_IN
            .into_iter()
            .filter(|id| *id != "omp" && (!stdio || *id != "antigravity"))
            .collect();
        assert_eq!(actual, expected);
    }
}

#[test]
fn managed_mcp_respects_native_session_configuration_limits() {
    let root = tempfile::tempdir().unwrap();
    let providers = configured(root.path(), |_| None);
    let mut config = StoredAgentConfig::default();
    for client in clients(&providers) {
        config.system_prompt = Some("x".repeat(65_536));
        assert_eq!(
            client.accepts_managed_mcp_config(&config),
            client.provider() != "opencode"
        );
        config.system_prompt = Some("x".repeat(256 * 1024));
        assert!(!client.accepts_managed_mcp_config(&config));
    }
}
