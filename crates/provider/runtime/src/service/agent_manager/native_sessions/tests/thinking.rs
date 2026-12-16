use super::imported_mode::history;
use super::*;

fn adopted_thinking(saved: Option<&str>, read: Option<&str>) -> Option<String> {
    let manager = AgentManager::new(Box::new(
        super::super::super::tests::MemoryRegistry::default(),
    ));
    let mut record = super::super::super::tests::stored_record();
    record.runtime_info = Some(StoredAgentRuntimeInfo {
        provider: record.provider.clone(),
        session_id: Some("native-1".to_owned()),
        model: None,
        thinking_option_id: saved.map(str::to_owned),
        mode_id: None,
        extra: None,
    });
    let mut history = history();
    history.config.thinking_option_id = read.map(str::to_owned);
    manager.apply_history(&mut record, &history);
    crate::service::agent_runtime::effective_thinking_option_id(&record).map(str::to_owned)
}

#[test]
fn history_without_a_thinking_level_keeps_the_saved_level() {
    assert_eq!(adopted_thinking(Some("low"), None).as_deref(), Some("low"));
}

#[test]
fn history_that_names_a_thinking_level_replaces_the_saved_level() {
    assert_eq!(
        adopted_thinking(Some("low"), Some("high")).as_deref(),
        Some("high")
    );
    assert_eq!(
        adopted_thinking(None, Some("high")).as_deref(),
        Some("high")
    );
    assert_eq!(adopted_thinking(None, None), None);
}
