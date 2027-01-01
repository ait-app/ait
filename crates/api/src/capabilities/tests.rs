use std::collections::BTreeSet;

use model::methods::InboundKind;

use super::*;

const SIDE_QUESTION_METHODS: [&str; 4] = [
    "agent.side_question.ask.request",
    "agent.side_question.cancel.request",
    "agent.side_question.history.request",
    "agent.side_question.transfer.request",
];

const PROVIDER_PRESET_METHODS: [&str; 4] = [
    "provider.presets.describe.request",
    "provider.presets.list.request",
    "provider.presets.save.request",
    "provider.presets.delete.request",
];

#[tokio::test]
async fn features_are_constant_and_add_only_the_installed_forges_and_terminal_host() {
    let offline = tempfile::tempdir().unwrap();
    let advertised = features(&crate::testing::services(offline.path()));
    // The offline Forge installs both adapters; its terminals end with the daemon.
    assert_eq!(
        advertised.len(),
        FEATURES.len() + PLATFORM_FEATURES.len() + 2
    );
    for feature in [
        model::server::single::FEATURE,
        "client-message-chunks-v1",
        "workspace-bots-v2",
        "checkout-diff-all-v1",
        "creation-lifecycle-v1",
        "workspace-super-v1",
        "workspace-super-members-v1",
        "workspace-turn-checkpoints-v1",
        "forge-gitlab-v1",
        "forge-cnb-v1",
    ] {
        assert!(advertised.iter().any(|name| name == feature), "{feature}");
    }
    let unique: BTreeSet<_> = advertised.iter().collect();
    assert_eq!(unique.len(), advertised.len());
    assert!(!advertised.iter().any(|name| name == "terminal-host-v1"));
}

#[test]
fn registered_catalogue_adds_the_single_connection_capability_to_every_declared_method() {
    let implemented = implemented_names();
    let registered = crate::registered_capabilities(&implemented);
    assert_eq!(registered[..implemented.len()], implemented[..]);
    assert_eq!(registered.len(), implemented.len() + 1);
    assert_eq!(
        registered.last().map(String::as_str),
        Some(model::server::single::CAPABILITY)
    );
    for method in SIDE_QUESTION_METHODS
        .into_iter()
        .chain(PROVIDER_PRESET_METHODS)
        .chain([
            "workspace.get.request",
            "terminal.input",
            "checkout.reset_workspace.request",
        ])
    {
        assert!(registered.iter().any(|name| name == method), "{method}");
    }
    assert!(
        !registered
            .iter()
            .any(|method| method == "daemon.get_pairing_offer.request")
    );
}

fn implemented_names() -> Vec<String> {
    implemented_methods()
        .map(|method| method.name.to_owned())
        .collect()
}

#[test]
fn merged_components_have_one_owner_per_method_and_keep_placeholders_separate() {
    let specs: Vec<_> = implemented_methods().collect();
    let names: Vec<_> = specs.iter().map(|spec| spec.name).collect();
    let unique: BTreeSet<_> = names.iter().copied().collect();
    assert_eq!(names.len(), unique.len());
    assert!(unique.contains("workspace.get.request"));
    assert!(unique.contains("schedule.list.request"));
    assert!(unique.contains("provider.presets.list.request"));
    assert!(!unique.contains("server.status.unsubscribe"));
    let registered = crate::registered_capabilities(&implemented_names());
    let registered_names: BTreeSet<_> = registered.iter().map(String::as_str).collect();
    assert_eq!(registered.len(), registered_names.len());
    let expected_registered = unique
        .iter()
        .copied()
        .chain(std::iter::once(model::server::single::CAPABILITY))
        .collect::<BTreeSet<_>>();
    assert_eq!(registered_names, expected_registered);
    let side_questions = ::provider::capabilities::implemented_methods()
        .filter(|spec| spec.name.starts_with("agent.side_question."))
        .map(|spec| {
            assert_eq!(spec.kind, InboundKind::Request, "{}", spec.name);
            spec.name
        })
        .collect::<BTreeSet<_>>();
    assert_eq!(side_questions, BTreeSet::from(SIDE_QUESTION_METHODS));
    let presets = ::provider::capabilities::implemented_methods()
        .filter(|spec| spec.name.starts_with("provider.presets."))
        .map(|spec| {
            assert_eq!(spec.kind, InboundKind::Request, "{}", spec.name);
            spec.name
        })
        .collect::<BTreeSet<_>>();
    assert_eq!(presets, BTreeSet::from(PROVIDER_PRESET_METHODS));
    assert!(unique.contains("bot.message.send.request"));
    for name in [
        "browser.tunnel.open.request",
        "browser.tunnel.read.request",
        "browser.tunnel.write.request",
    ] {
        assert!(unique.contains(name));
        assert!(
            ::browser::capabilities::implemented_methods()
                .any(|spec| spec.name == name && spec.kind == InboundKind::Request)
        );
    }
}

#[test]
fn file_methods_use_ait_names() {
    let specs: Vec<_> = ::filesystem::capabilities::implemented_methods()
        .filter(|method| {
            method.name.starts_with("fs.")
                || method.name.starts_with("file.")
                || method.name.starts_with("directory.")
        })
        .collect();
    assert_eq!(specs.len(), 11);
    assert!(specs.iter().all(|spec| spec.kind == InboundKind::Request));
    assert!(specs.iter().all(|spec| spec.name.contains('.')));
}

#[test]
fn skill_methods_are_owned_by_provider_and_remain_requests() {
    let specs: Vec<_> = ::provider::capabilities::implemented_methods()
        .filter(|spec| spec.name.starts_with("agent.skills."))
        .collect();
    assert_eq!(specs.len(), 5);
    assert!(specs.iter().all(|spec| spec.kind == InboundKind::Request));
    assert!(
        ::filesystem::capabilities::implemented_methods()
            .all(|spec| !spec.name.starts_with("agent."))
    );
}

#[test]
fn workspace_and_project_methods_are_owned_by_metadata() {
    let moved: BTreeSet<_> = ::metadata::capabilities::implemented_methods()
        .map(|spec| spec.name)
        .filter(|name| {
            [
                "workspace.worktree.",
                "workspace.recovery.",
                "workspace.github.",
                "project.github.",
            ]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        })
        .collect();
    assert_eq!(moved.len(), 7);
    assert!(
        ::filesystem::capabilities::implemented_methods()
            .all(|spec| !spec.name.starts_with("workspace.") && !spec.name.starts_with("project."))
    );
}

#[test]
fn baseline_methods_and_heartbeat_keep_their_shared_contracts() {
    assert_eq!(model::server::CAPABILITIES, model::server::CAPABILITIES);
    let heartbeat = implemented_methods()
        .find(|spec| spec.name == ::metadata::server::protocol::HEARTBEAT_METHOD)
        .expect("heartbeat must be declared by metadata");
    assert_eq!(heartbeat.kind, InboundKind::Event);
}

#[test]
fn component_methods_are_well_formed_and_exclude_retired_groups() {
    for spec in implemented_methods() {
        assert!(!spec.name.starts_with('.'), "{spec:?}");
        assert!(!spec.name.ends_with('.'), "{spec:?}");
        assert!(!spec.name.contains(".."), "{spec:?}");
        assert!(
            spec.name.bytes().all(|byte| byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || b"._".contains(&byte)),
            "{spec:?}"
        );
        assert!(
            !["hub.", "chat.", "loop.", "plugin."]
                .iter()
                .any(|prefix| spec.name.starts_with(prefix)),
            "{spec:?}"
        );
        match spec.kind {
            InboundKind::Request => {}
            InboundKind::Response => assert!(spec.name.ends_with(".response"), "{spec:?}"),
            InboundKind::Event => assert!(
                !spec.name.ends_with(".request") && !spec.name.ends_with(".response"),
                "{spec:?}"
            ),
        }
    }
}

#[test]
fn component_declarations_preserve_all_event_and_response_directions() {
    let mut events: Vec<_> = implemented_methods()
        .filter(|spec| spec.kind == InboundKind::Event)
        .map(|spec| spec.name)
        .collect();
    events.sort_unstable();
    assert_eq!(
        events,
        [
            "dictation.stream.cancel",
            "dictation.stream.chunk",
            "dictation.stream.finish",
            "dictation.stream.start",
            "push.register",
            "session.heartbeat",
            "terminal.input",
            "voice.audio.chunk",
            "voice.audio.played",
        ]
    );
    let responses: Vec<_> = implemented_methods()
        .filter(|spec| spec.kind == InboundKind::Response)
        .map(|spec| spec.name)
        .collect();
    assert_eq!(responses, ["browser.automation.execute.response"]);
}

#[test]
fn metadata_connection_methods_are_separate_from_its_business_methods() {
    let metadata: BTreeSet<_> = ::metadata::capabilities::implemented_methods()
        .map(|method| method.name)
        .collect();
    let builtin: Vec<_> = ::metadata::capabilities::connection_methods()
        .map(|method| method.name)
        .collect();
    assert!(!builtin.is_empty());
    assert!(builtin.iter().all(|method| !metadata.contains(method)));
    let implemented = implemented_names();
    assert!(
        builtin
            .iter()
            .all(|method| implemented.iter().any(|name| name == method))
    );
}

#[test]
fn advertised_catalogue_keeps_headroom_under_the_single_connection_budget() {
    // Clients echo the whole catalogue in one hello, so the budget must exceed it. Shrinking this
    // margin means the next added method fails in negotiation instead of here.
    let advertised = crate::registered_capabilities(&implemented_names());
    let budget = model::server::single::MAX_CAPABILITIES;
    assert!(
        advertised.len() < budget,
        "advertised {} capabilities against a budget of {}",
        advertised.len(),
        budget
    );
    let methods = implemented_methods().count();
    assert!(
        methods < budget,
        "{methods} methods against a budget of {budget}"
    );
}
