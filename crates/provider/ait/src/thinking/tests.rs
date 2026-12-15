use super::*;
use std::sync::{Arc, OnceLock};

use pi_ai::{Context, StreamOptions};

fn choices(url: &str, name: &str) -> Vec<String> {
    let mut row = json!({});
    describe(
        &mut row,
        &Model {
            api: "openai-completions".into(),
            base_url: url.into(),
            id: name.into(),
            ..Model::default()
        },
    );
    row["thinkingOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|entry| entry["id"].as_str().expect("id").to_owned())
        .collect()
}

#[test]
fn catalog_distinguishes_disabled_and_default_effort() {
    let proxy = "https://example.org/v1";
    assert_eq!(
        choices(proxy, "gpt-5.4"),
        ["default", "off", "low", "medium", "high", "xhigh"]
    );
    assert_eq!(
        choices(proxy, "gpt-5"),
        ["default", "minimal", "low", "medium", "high"]
    );
    assert_eq!(
        choices(proxy, "o3-mini"),
        ["default", "low", "medium", "high"]
    );
    assert!(choices(proxy, "gpt-4o").is_empty());
    assert!(choices(proxy, "gpt-5-custom").is_empty());
    assert!(choices(proxy, "deepseek-v4-pro").is_empty());
    assert_eq!(
        choices("https://api.deepseek.com/v1/", "deepseek-v4-pro"),
        ["default", "off", "high", "max"]
    );
}

#[test]
fn preserves_chat_transport_credentials_and_connection_identity() {
    let mut model = Model {
        id: "gpt-5.4".into(),
        provider: "ait-agent".into(),
        api: "openai-completions".into(),
        base_url: "https://proxy.example.org/v1".into(),
        ..Model::default()
    };
    let original = model.clone();
    for id in [None, Some("default")] {
        assert_eq!(configure(&mut model, id), Ok(None));
        assert_eq!(model, original);
    }
    for bad in ["", "HIGH", "max", "minimal", "unknown"] {
        assert_eq!(configure(&mut model, Some(bad)), Err(Error::Rejected));
        assert_eq!(model, original);
    }
    assert_eq!(
        configure(&mut model, Some("off")),
        Ok(Some(ThinkingLevel::Off))
    );
    assert_eq!(model.base_url, original.base_url);
    assert_eq!(model.api, original.api);
    assert_eq!(model.provider, original.provider);
    assert!(model.headers.is_empty());
    assert!(model.compat.is_none());
    assert!(model.reasoning);
    assert_eq!(
        model.thinking_level_map.expect("level map")["off"].as_deref(),
        Some("none")
    );
}

#[test]
fn uses_vendor_format_only_on_the_matching_endpoint() {
    let mut model = Model {
        id: "deepseek-v4-pro".into(),
        provider: "ait-agent".into(),
        api: "openai-completions".into(),
        base_url: "https://api.deepseek.com/v1".into(),
        ..Model::default()
    };
    assert_eq!(
        configure(&mut model, Some("max")),
        Ok(Some(ThinkingLevel::Max))
    );
    assert_eq!(
        model.compat.expect("native format")["thinkingFormat"],
        "deepseek"
    );
    assert_eq!(model.base_url, "https://api.deepseek.com/v1");
    let toggle = Model {
        reasoning: true,
        thinking_level_map: Some(std::collections::BTreeMap::new()),
        compat: Some(json!({"supportsReasoningEffort":false})),
        ..Model::default()
    };
    assert!(levels(&toggle, &Model::default()).is_empty());
}

// Exercise the pinned Pi encoder without connecting to any upstream host.
async fn encode(url: &str, id: &str, effort: &str) -> Value {
    let mut model = Model {
        id: id.into(),
        provider: "ait-agent".into(),
        api: "openai-completions".into(),
        base_url: url.into(),
        ..Model::default()
    };
    let reasoning = configure(&mut model, Some(effort)).expect("supported level");
    let compat = model.compat.as_ref().expect("endpoint settings");
    assert!(compat.get("sendSessionAffinityHeaders").is_none());
    model.base_url = "http://127.0.0.1:9/v1".into();
    let body = Arc::new(OnceLock::new());
    let slot = body.clone();
    let mut options = StreamOptions {
        reasoning,
        api_key: Some("fixture".into()),
        ..StreamOptions::default()
    };
    let cancel = options.cancel.clone();
    options.on_payload = Some(pi_ai::payload_hook(move |payload, _| {
        slot.set(payload.clone()).expect("one payload");
        cancel.cancel();
        None
    }));
    pi_ai::stream(&model, &Context::default(), options)
        .result(&model)
        .await;
    body.get().expect("captured payload").clone()
}

#[tokio::test]
async fn pi_encodes_native_efforts_and_explicit_off() {
    let url = "https://api.deepseek.com/v1";
    let max = encode(url, "deepseek-v4-pro", "max").await;
    assert_eq!(max["thinking"]["type"], "enabled");
    assert_eq!(max["reasoning_effort"], "max");
    let off = encode(url, "deepseek-v4-pro", "off").await;
    assert_eq!(off["thinking"]["type"], "disabled");
    assert!(off.get("reasoning_effort").is_none());
    let router = encode("https://openrouter.ai/api/v1", "openai/gpt-5.4", "high").await;
    assert_eq!(router["reasoning"]["effort"], "high");
    assert!(router.get("reasoning_effort").is_none());
}
