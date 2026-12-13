use std::collections::{BTreeMap, BTreeSet};

use super::{TOKEN, ready, start};

const API_CONTROL_METHODS: [&str; 14] = [
    "relay.status.request",
    "relay.start.request",
    "relay.stop.request",
    "publication.status.request",
    "publication.authorize.request",
    "publication.stop.request",
    "share.task.submit.request",
    "share.task.list.request",
    "rules.list.request",
    "rules.set.request",
    "share.list.request",
    "share.set.request",
    "share.remove.request",
    "share.groups.list.request",
];

#[tokio::test]
async fn production_installs_every_in_scope_method_without_placeholders() {
    let root = tempfile::tempdir().unwrap();
    let log = root.path().join("server.log");
    let mut server = start(&root.path().join("state"), &log);
    let address = ready(&mut server, &log).await;
    let info: model::server::ServerInfo = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("http://{address}/v1/server/info"))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let published = info.capabilities.into_iter().collect::<BTreeSet<_>>();
    let implemented = info
        .implemented_capabilities
        .into_iter()
        .collect::<BTreeSet<_>>();
    let catalog = component_catalog();
    let expected = catalog
        .keys()
        .copied()
        .chain(metadata::capabilities::connection_methods().map(|method| method.name))
        .chain(API_CONTROL_METHODS)
        .map(str::to_owned)
        .collect::<BTreeSet<_>>();
    assert_eq!(implemented, expected);
    assert!(implemented.contains("bot.message.send.request"));
    assert!(implemented.contains("workspace.get.request"));
    assert!(implemented.is_subset(&published));
    assert!(!published.iter().any(|name| {
        ["hub.", "chat.", "loop.", "plugin."]
            .iter()
            .any(|prefix| name.starts_with(prefix))
    }));
    for retired in [
        "project.open",
        "project.list",
        "project.get",
        "project.close",
    ] {
        assert!(!published.contains(retired));
        assert!(!implemented.contains(retired));
    }
    for name in [
        "browser.tunnel.open.request",
        "browser.tunnel.read.request",
        "browser.tunnel.write.request",
        "workspace.setup.summary.request",
        "workspace.setup.subscribe.request",
        "agent.side_question.ask.request",
        "agent.side_question.cancel.request",
        "agent.side_question.history.request",
        "agent.side_question.transfer.request",
        "provider.presets.describe.request",
        "provider.presets.list.request",
        "provider.presets.save.request",
        "provider.presets.delete.request",
    ] {
        assert!(implemented.contains(name));
        assert_eq!(
            catalog.get(name),
            Some(&model::methods::InboundKind::Request)
        );
    }
    assert_eq!(
        catalog.get("workspace.get.request"),
        Some(&model::methods::InboundKind::Request)
    );
    for method in [
        "server.info",
        "connection.ping",
        "subscription.release.request",
        "session.heartbeat",
        "creation.subscribe.request",
    ] {
        assert!(implemented.contains(method));
        assert!(
            !catalog.contains_key(method),
            "API connection method: {method}"
        );
    }
    assert!(catalog.keys().all(|method| published.contains(*method)));
    let placeholders = catalog
        .into_iter()
        .filter(|(method, _)| !implemented.contains(*method))
        .collect::<Vec<_>>();
    assert_eq!(placeholders.len(), 0);
    assert_eq!(
        published
            .difference(&implemented)
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["connection.single.v1"]
    );
}

fn component_catalog() -> BTreeMap<&'static str, model::methods::InboundKind> {
    let declared = schedule::capabilities::implemented_methods()
        .chain(bot::capabilities::implemented_methods())
        .chain(browser::capabilities::implemented_methods())
        .chain(voice::capabilities::implemented_methods())
        .chain(metadata::capabilities::implemented_methods())
        .chain(filesystem::capabilities::implemented_methods())
        .chain(provider::capabilities::implemented_methods())
        .chain(terminal::capabilities::implemented_methods())
        .collect::<Vec<_>>();
    let catalog = declared
        .iter()
        .map(|spec| (spec.name, spec.kind))
        .collect::<BTreeMap<_, _>>();
    assert_eq!(catalog.len(), declared.len(), "methods have unique owners");
    catalog
}
