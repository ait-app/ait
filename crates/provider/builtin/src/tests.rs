use std::cell::RefCell;
use std::collections::BTreeSet;
use std::ffi::OsString;

use domain::agent_runtime::StoredAgentConfig;
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use provider::service::agent_manager::{AgentManager, AgentManagerError};
use provider::testing::{Manager, clients, summary_clients};

use super::*;

mod runtime_decisions;
mod runtime_provider_ids;
#[cfg(unix)]
mod summary;

/// Every built-in provider identity, sorted; registration order only orders incident evidence.
const BUILT_IN: [&str; 10] = [
    "ait-agent",
    "antigravity",
    "claude",
    "codex",
    "codex-cloud",
    "deepseek-harness",
    "minimax-code",
    "omp",
    "opencode",
    "pi",
];

#[test]
fn the_built_in_set_registers_every_adapter_once() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("absent");
    let mut manager = AgentManager::new(Box::new(FileBackedAgentRuntimeRegistry::new(
        data.join("agents.json"),
    )));

    let providers = configured(&data, |_| None);
    let mut registered: Vec<_> = clients(&providers)
        .iter()
        .map(|client| client.provider())
        .collect();
    registered.sort_unstable();
    assert_eq!(registered, BUILT_IN);
    providers.register(&mut manager).unwrap();
    assert!(matches!(
        configured(&data, |_| None).register(&mut manager),
        Err(AgentManagerError::AlreadyExists(id)) if BUILT_IN.contains(&id.as_str())
    ));
    let manager = Manager::new(manager);
    for provider in BUILT_IN {
        manager.validate_provider(provider).unwrap();
    }
    assert!(!data.exists());
}

/// Every launcher variable `configured` reads, sorted; renaming one is a breaking change.
const LAUNCHER_VARIABLES: [&str; 10] = [
    "AIT_SERVER_ANTIGRAVITY_BIN",
    "AIT_SERVER_CLAUDE_BIN",
    "AIT_SERVER_CODEX_BIN",
    "AIT_SERVER_DEEPSEEK_HARNESS_BIN",
    "AIT_SERVER_DEEPSEEK_HARNESS_PROFILE",
    "AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT",
    "AIT_SERVER_MINIMAX_CODE_BIN",
    "AIT_SERVER_OMP_BIN",
    "AIT_SERVER_OPENCODE_BIN",
    "AIT_SERVER_PI_BIN",
];

#[test]
fn configured_reads_exactly_the_launcher_variables() {
    let root = tempfile::tempdir().unwrap();
    let requested = RefCell::new(BTreeSet::new());

    let _providers = configured(root.path(), |name| {
        requested.borrow_mut().insert(name.to_owned());
        name.ends_with("_BIN")
            .then(|| root.path().join(name).into_os_string())
    });

    assert_eq!(
        requested.into_inner(),
        LAUNCHER_VARIABLES.map(str::to_owned).into()
    );
}

#[test]
fn unset_launcher_variables_select_the_default_programs() {
    let root = tempfile::tempdir().unwrap();
    // Antigravity and DeepSeek Harness search installed programs when unset; keep them offline.
    let providers = configured(root.path(), |name| {
        matches!(
            name,
            "AIT_SERVER_ANTIGRAVITY_BIN" | "AIT_SERVER_DEEPSEEK_HARNESS_BIN"
        )
        .then(|| root.path().join(name).into_os_string())
    });

    for (provider, program) in [
        ("claude", "claude"),
        ("codex", "codex"),
        ("codex-cloud", "codex"),
        ("minimax-code", "mcode"),
        ("omp", "omp"),
        ("opencode", "opencode"),
        ("pi", "pi"),
    ] {
        let client = clients(&providers)
            .iter()
            .find(|client| client.provider() == provider)
            .unwrap();
        // The program is private; the derived `Debug` is the only public view of it.
        assert!(
            format!("{client:?}").contains(&format!("program: {program:?}")),
            "{provider}"
        );
    }
}

#[tokio::test]
async fn explicit_missing_executables_do_not_fall_back_to_installed_programs() {
    let root = tempfile::tempdir().unwrap();
    let providers = configured(root.path(), |name| {
        name.ends_with("_BIN")
            .then(|| root.path().join(name).into_os_string())
    });

    for client in clients(&providers) {
        assert!(
            !client.is_available().await.unwrap(),
            "{}",
            client.provider()
        );
    }
    for client in summary_clients(&providers) {
        assert!(
            !client.is_available().await.unwrap(),
            "{}",
            client.provider()
        );
    }
}

#[test]
fn only_the_unpinned_harness_advertises_the_launch_command() {
    let root = tempfile::tempdir().unwrap();
    let providers = providers_with_launch_commands(root.path(), |_| Some(Vec::new()), |_| None);
    let configurable = std::env::var_os("AIT_SERVER_DEEPSEEK_HARNESS_BIN").is_none();
    for client in clients(&providers) {
        assert_eq!(
            client.supports_launch_command(),
            configurable && client.provider() == "deepseek-harness"
        );
    }
    for client in summary_clients(&providers) {
        assert_eq!(
            client.supports_launch_command(),
            configurable && client.provider() == "deepseek-harness"
        );
    }
    let pinned = assemble(
        root.path(),
        |name| (name == "AIT_SERVER_DEEPSEEK_HARNESS_BIN").then(|| "custom-dsh".into()),
        || panic!("an explicit binary must take precedence"),
        |_| None,
    );
    assert!(
        clients(&pinned)
            .iter()
            .all(|client| !client.supports_launch_command())
    );
}

#[test]
fn dsh_transport_override_preserves_native_and_acp_capabilities() {
    let root = tempfile::tempdir().unwrap();
    for (transport, native) in [(None, true), (Some("acp"), false), (Some("ACP"), true)] {
        let providers = configured(root.path(), |name| {
            (name == "AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT")
                .then(|| transport.map(OsString::from))
                .flatten()
        });
        let dsh = clients(&providers)
            .iter()
            .find(|client| client.provider() == "deepseek-harness")
            .unwrap();
        assert_eq!(dsh.supports_history_replay(), native);
        assert_eq!(
            dsh.settings(&StoredAgentConfig::default())["capabilities"]["supportsDynamicModes"],
            native
        );
    }
}
