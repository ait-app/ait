use std::collections::BTreeSet;

use super::*;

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
