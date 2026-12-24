use super::*;

#[test]
fn every_worker_method_has_a_canonical_operation_and_explicit_ownership() {
    let connection_owned = [
        "agent.context.compact.request",
        "agent.timeline.append.request",
        "agent.timeline.set_subscription.request",
        // Timeline exports ride their own bounded dispatch channel, never the worker lanes.
        "agent.timeline.export.request",
        "agent.timeline.export.cancel.request",
    ];
    for spec in crate::capabilities::implemented_methods() {
        // Skills and native MCP configuration have host-wide services of their own.
        let host_wide = ["agent.skills.", "agent.mcp."]
            .iter()
            .any(|prefix| spec.name.starts_with(prefix));
        if host_wide || connection_owned.contains(&spec.name) {
            continue;
        }
        let operation =
            Operation::parse(spec.name).unwrap_or_else(|_| panic!("unclassified {}", spec.name));
        assert_eq!(operation.as_str(), spec.name);
        if operation.access() == Access::Session || operation.access() == Access::Timeline {
            assert!(operation.target().is_some(), "{} has no target", spec.name);
        }
    }
    for method in connection_owned
        .into_iter()
        .chain(["unknown", "agent.provider_subagents.unknown"])
    {
        assert_eq!(Operation::parse(method), Err(ErrorCode::MethodNotFound));
    }
}

#[test]
fn child_and_plugin_operations_use_their_own_identity_fields() {
    for operation in [
        Operation::Subagents,
        Operation::UnifiedSubagents,
        Operation::ChildTimeline,
        Operation::ChildGuide,
        Operation::ChildStop,
    ] {
        assert_eq!(operation.access(), Access::Session);
        assert_eq!(operation.target().unwrap().pointer(), "/parentAgentId");
    }
    assert_eq!(
        Operation::AppendTimeline.target().unwrap().pointer(),
        "/request/agentId"
    );
    assert_eq!(Operation::Rewind.target().unwrap().pointer(), "/agentId");
    assert_eq!(Operation::Snapshot.access(), Access::Catalog);
    let known = Operation::parse("internal.provider.availability").unwrap();
    assert_eq!(known, Operation::KnownAvailable);
    assert_eq!(known.as_str(), "internal.provider.availability");
    assert_eq!(known.access(), Access::Catalog);
    assert!(known.target().is_none());
    assert_eq!(Operation::Archive.access(), Access::Mutation);
}

#[test]
fn ledger_summaries_are_host_reads_without_an_agent_target() {
    assert_eq!(
        Operation::parse("provider.usage.ledger.request"),
        Ok(Operation::UsageLedger)
    );
    assert_eq!(Operation::UsageLedger.access(), Access::Read);
    assert_eq!(Operation::UsageLedger.target(), None);
}

#[test]
fn parsing_matches_whole_segments_under_each_root() {
    for method in [
        "agent.subagents.unknown.request",
        "agent.timeline.get.extra.request",
        "agent.get.extra.request",
        "provider.usage.request",
        "internal.voice.request",
        "internal.workspace.agent.create.extra",
        "agentget.request",
    ] {
        assert_eq!(
            Operation::parse(method),
            Err(ErrorCode::MethodNotFound),
            "{method}"
        );
    }
    assert_eq!(
        Operation::parse("internal.voice.cancel"),
        Ok(Operation::VoiceCancel)
    );
    assert_eq!(
        Operation::parse("agent.commands.list.v2.request"),
        Ok(Operation::CommandsV2)
    );
}
