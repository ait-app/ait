use std::collections::{BTreeMap, BTreeSet};

use super::*;
use model::methods::InboundKind;

#[tokio::test]
async fn every_catalog_placeholder_uses_its_canonical_envelope_and_explicit_error() {
    let fixture = Fixture::start().await;
    let implemented = fixture.api.shared.info.implemented_capabilities.clone();
    let catalog = capabilities::implemented_methods()
        .map(|spec| (spec.name, spec.kind))
        .collect::<BTreeMap<_, _>>();
    let catalog_names = catalog.keys().copied().collect::<BTreeSet<_>>();
    let graphical_only: BTreeSet<_> = ::desktop::METHODS.iter().map(|spec| spec.name).collect();
    let installed_names = implemented
        .iter()
        .map(String::as_str)
        .collect::<BTreeSet<_>>();
    let placeholders = catalog
        .into_iter()
        .filter(|(method, _)| !installed_names.contains(method))
        .collect::<Vec<_>>();
    let placeholder_names = placeholders
        .iter()
        .map(|(method, _)| *method)
        .collect::<BTreeSet<_>>();
    assert!(graphical_only.is_subset(&placeholder_names));
    assert!(placeholder_names.is_disjoint(&installed_names));
    assert_eq!(
        catalog_names,
        installed_names
            .union(&placeholder_names)
            .copied()
            .collect::<BTreeSet<_>>()
    );
    for method in [
        "agent.side_question.ask.request",
        "agent.side_question.cancel.request",
        "agent.side_question.history.request",
        "agent.side_question.transfer.request",
        "provider.presets.describe.request",
        "provider.presets.list.request",
        "provider.presets.save.request",
        "provider.presets.delete.request",
    ] {
        assert!(
            placeholders.contains(&(method, InboundKind::Request)),
            "{method}"
        );
    }
    assert!(placeholders.contains(&("workspace.get.request", InboundKind::Request)));
    for batch in placeholders.chunks(64) {
        let mut socket = fixture.socket().await;
        let mut offer = hello();
        offer["capabilities"] = json!(batch.iter().map(|(method, _)| method).collect::<Vec<_>>());
        send(&mut socket, offer).await;
        assert_headless_negotiation(&receive(&mut socket).await, batch, &graphical_only);
        for (method, kind) in batch {
            let result = match kind {
                InboundKind::Request => request(&mut socket, method, Value::Null).await,
                InboundKind::Event => {
                    send(
                        &mut socket,
                        json!({"type":"event","method":method,"params":{}}),
                    )
                    .await;
                    receive(&mut socket).await
                }
                InboundKind::Response => {
                    send(
                        &mut socket,
                        json!({
                            "type":"response",
                            "request_id":"browser-1",
                            "method":method,
                            "params":{},
                        }),
                    )
                    .await;
                    receive(&mut socket).await
                }
            };
            let expected = if graphical_only.contains(method) {
                "unsupported_capability"
            } else {
                "not_implemented"
            };
            assert_eq!(result["code"], expected, "{method}");
            assert_eq!(result["retryable"], false, "{method}");
            assert_eq!(
                result["request_id"],
                match kind {
                    InboundKind::Request => json!("r1"),
                    InboundKind::Event => Value::Null,
                    InboundKind::Response => json!("browser-1"),
                },
                "{method}"
            );
        }
    }
    fixture.stop().await;
}

fn assert_headless_negotiation(
    response: &Value,
    offered: &[(&str, InboundKind)],
    graphical_only: &BTreeSet<&str>,
) {
    let expected: Vec<_> = offered
        .iter()
        .map(|(method, _)| *method)
        .filter(|method| !graphical_only.contains(method))
        .collect();
    let mut negotiated: Vec<String> =
        serde_json::from_value(response["negotiated_capabilities"].clone()).unwrap();
    negotiated.sort_unstable();
    assert_eq!(negotiated, expected);
}

#[tokio::test]
async fn placeholder_negotiation_wrong_kind_and_legacy_names_are_distinct() {
    let fixture = Fixture::start().await;
    let mut socket = fixture.socket().await;
    send(&mut socket, hello()).await;
    receive(&mut socket).await;
    assert_eq!(
        request(&mut socket, "schedule.list.request", Value::Null).await["code"],
        "unsupported_capability"
    );
    assert_eq!(
        request(&mut socket, "schedule/list", Value::Null).await["code"],
        "method_not_found"
    );
    send(
        &mut socket,
        json!({"type":"event","method":"schedule.list.request"}),
    )
    .await;
    assert_eq!(receive(&mut socket).await["code"], "invalid_message");
    assert_eq!(
        request(&mut socket, "terminal.input", Value::Null).await["code"],
        "invalid_message"
    );
    assert_eq!(
        request(
            &mut socket,
            "connection.ping",
            json!({"nonce":"still-open"})
        )
        .await["result"]["nonce"],
        "still-open"
    );
    fixture.stop().await;
}

#[tokio::test]
async fn removed_groups_are_not_negotiable_and_requests_are_unknown() {
    let fixture = Fixture::start().await;
    let names = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../scripts/fixtures/paseo/excluded-inbound.txt"
    ))
    .lines()
    .filter(|line| !line.starts_with('#') && !line.is_empty())
    .flat_map(|name| {
        let canonical = if name.starts_with("hub.")
            || name.starts_with("plugin.")
            || name.ends_with(".request")
        {
            name.to_owned()
        } else {
            format!("{}.request", name.replace('/', "."))
        };
        [name.to_owned(), canonical]
    })
    .collect::<BTreeSet<_>>();
    let mut socket = fixture.socket().await;
    let mut offer = hello();
    offer["capabilities"] = json!(names);
    send(&mut socket, offer).await;
    assert_eq!(
        receive(&mut socket).await["negotiated_capabilities"],
        json!([])
    );
    for name in &names {
        assert!(!fixture.api.shared.info.capabilities.contains(name));
        assert_eq!(
            request(&mut socket, name, json!({})).await["code"],
            "method_not_found",
            "{name}"
        );
    }
    let mut required = fixture.socket().await;
    let mut offer = hello();
    offer["required_capabilities"] = json!(names);
    send(&mut required, offer).await;
    assert_eq!(
        receive(&mut required).await["code"],
        "unsupported_capability"
    );
    fixture.stop().await;
}
