use super::*;

const FLASH: &str = "m:minimax:MiniMax-M3.1-Flash";
const M3: &str = "m:minimax:MiniMax-M3";

fn variants() -> (tempfile::TempDir, MiniMaxClient, AgentSessionSpec) {
    let (root, client, spec) = fixture();
    std::fs::write(root.path().join("scenario"), "variants").unwrap();
    (root, client, spec)
}

/// Model, thinking level and thinking toggle state a new session confirms for `spec`.
async fn runtime(
    client: &MiniMaxClient,
    spec: &AgentSessionSpec,
) -> Result<(Option<String>, Option<String>, Option<bool>), AgentSessionError> {
    let mut session = client.create_session(spec).await?;
    let info = session.runtime_info().await.unwrap();
    let settings = session.control_settings(&spec.config).unwrap();
    session.close().await.unwrap();
    Ok((
        info.model,
        info.thinking_option_id,
        toggle(settings["features"].as_array().unwrap()),
    ))
}

/// Value of the thinking toggle among `features`; `None` when it is not offered.
fn toggle(features: &[Value]) -> Option<bool> {
    features
        .iter()
        .find(|feature| feature["id"] == "thinking_mode")
        .map(|feature| feature["value"].as_bool().unwrap())
}

fn thinking(spec: &mut AgentSessionSpec, on: bool) {
    spec.config.feature_values = Some(std::collections::BTreeMap::from([(
        "thinking_mode".into(),
        json!(on),
    )]));
}

fn requested_models(root: &tempfile::TempDir) -> Vec<String> {
    std::fs::read_to_string(root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|request| request["params"]["configId"] == "model")
        .map(|request| request["params"]["value"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn discovery_lists_each_model_once_with_its_native_thinking_levels() {
    let (_root, client, spec) = variants();

    let details = client.discover(&spec.cwd).await.unwrap();

    assert_eq!(
        details.models,
        vec![
            json!({"provider":PROVIDER,"id":FLASH,"label":"M3.1-Flash","isDefault":true,
                "isSelectable":true,"defaultThinkingOptionId":"default",
                "thinkingOptions":[
                    {"id":"default","label":"Default","isDefault":true},
                    {"id":"low","label":"Low","isDefault":false}]}),
            json!({"provider":PROVIDER,"id":M3,"label":"M3","isDefault":false,
                "isSelectable":true,"thinkingOptions":[]}),
        ]
    );
    // Native refuses Flash without reasoning, so its toggle has nothing to switch to.
    assert_eq!(toggle(&details.features), None);
}

#[tokio::test]
async fn every_discovered_thinking_level_is_selected_on_the_reasoning_variant() {
    let (_root, client, mut spec) = variants();
    let details = client.discover(&spec.cwd).await.unwrap();
    spec.config.model = Some(FLASH.into());
    for option in details.models[0]["thinkingOptions"].as_array().unwrap() {
        spec.config.thinking_option_id = option["id"].as_str().map(str::to_owned);

        let selected = runtime(&client, &spec).await.unwrap();

        assert_eq!(
            selected,
            (
                Some(FLASH.into()),
                spec.config.thinking_option_id.clone(),
                None
            )
        );
    }
}

#[tokio::test]
async fn the_thinking_toggle_selects_the_native_variant() {
    let (root, client, mut spec) = variants();
    spec.config.model = Some(M3.into());
    for on in [false, true] {
        thinking(&mut spec, on);

        let selected = runtime(&client, &spec).await.unwrap();

        assert_eq!(selected, (Some(M3.into()), None, Some(on)));
    }
    assert_eq!(
        requested_models(&root),
        [format!("{M3}:v:"), format!("{M3}:v:thinking")]
    );
}

#[tokio::test]
async fn a_running_session_shows_the_configured_toggle_before_the_next_turn() {
    let (_root, client, mut spec) = variants();
    spec.config.model = Some(M3.into());
    let mut session = client.create_session(&spec).await.unwrap();
    let confirmed = session.control_settings(&spec.config).unwrap();
    thinking(&mut spec, false);

    let configured = session.control_settings(&spec.config).unwrap();

    assert_eq!(
        toggle(confirmed["features"].as_array().unwrap()),
        Some(true)
    );
    assert_eq!(
        toggle(configured["features"].as_array().unwrap()),
        Some(false)
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_level_the_model_lacks_is_ignored_with_thinking_off_and_on() {
    let (_root, client, mut spec) = variants();
    spec.config.model = Some(M3.into());
    spec.config.thinking_option_id = Some("low".into());
    thinking(&mut spec, false);

    let off = runtime(&client, &spec).await;
    thinking(&mut spec, true);
    let on = runtime(&client, &spec).await;

    assert_eq!(off.unwrap(), (Some(M3.into()), None, Some(false)));
    // M3's reasoning variant offers no levels, so one carried over from Flash is not applied.
    assert_eq!(on.unwrap(), (Some(M3.into()), None, Some(true)));
}

#[tokio::test]
async fn draft_features_offer_the_toggle_when_native_accepts_both_variants() {
    let (root, client, mut spec) = variants();
    spec.config.model = Some(M3.into());

    let optional = client.draft_features(&spec).await.unwrap();
    spec.config.model = Some(FLASH.into());
    let required = client.draft_features(&spec).await.unwrap();

    assert_eq!(toggle(&optional), Some(true));
    assert_eq!(toggle(&required), None);
    assert_eq!(
        requested_models(&root),
        [
            format!("{M3}:v:thinking"),
            format!("{M3}:v:"),
            format!("{FLASH}:v:")
        ]
    );
}

#[tokio::test]
async fn draft_features_reuse_variants_that_discovery_confirmed() {
    let (root, client, mut spec) = variants();
    client.discover(&spec.cwd).await.unwrap();
    let discovered = requested_models(&root).len();
    spec.config.model = Some(M3.into());

    let features = client.draft_features(&spec).await.unwrap();

    assert_eq!(toggle(&features), Some(true));
    assert_eq!(
        requested_models(&root)[discovered..],
        [format!("{M3}:v:thinking")]
    );
}

#[tokio::test]
async fn a_toggle_the_model_cannot_honour_falls_back_past_rejected_variants() {
    let (root, client, mut spec) = variants();
    spec.config.model = Some(M3.into());
    thinking(&mut spec, false);
    let mut session = client.create_session(&spec).await.unwrap();
    let mut flash = spec.config.clone();
    flash.model = Some(FLASH.into());

    session.start_turn("hello", &flash).await.unwrap();

    let info = session.runtime_info().await.unwrap();
    assert_eq!(info.model.as_deref(), Some(FLASH));
    assert_eq!(info.thinking_option_id.as_deref(), Some("default"));
    assert!(
        requested_models(&root).ends_with(&[format!("{FLASH}:v:"), format!("{FLASH}:v:thinking")])
    );
    let settings = session.control_settings(&flash).unwrap();
    assert_eq!(toggle(settings["features"].as_array().unwrap()), None);
    finish(session.as_mut()).await;
    // The refused variant is not requested again while another one works.
    session.start_turn("hello", &flash).await.unwrap();
    finish(session.as_mut()).await;
    let refused = format!("{FLASH}:v:");
    assert_eq!(
        requested_models(&root)
            .iter()
            .filter(|model| **model == refused)
            .count(),
        1
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn thinking_identities_stored_before_the_toggle_keep_their_variant() {
    let (_root, client, mut spec) = variants();
    for (model, stored, confirmed) in [
        (M3, "off", (None, Some(false))),
        (M3, "thinking", (None, Some(true))),
        (FLASH, "thinking:low", (Some("low"), Some(true))),
        // Native refuses Flash without reasoning; the toggle goes once that is known.
        (FLASH, "off", (Some("default"), None)),
    ] {
        spec.config.model = Some(model.into());
        spec.config.thinking_option_id = Some(stored.into());

        let (selected, level, on) = runtime(&client, &spec).await.unwrap();

        assert_eq!(selected.as_deref(), Some(model), "{model} {stored}");
        assert_eq!((level.as_deref(), on), confirmed, "{model} {stored}");
    }
}

#[tokio::test]
async fn stored_native_variants_and_unknown_thinking_identities() {
    let (_root, client, mut spec) = variants();
    spec.config.model = Some(format!("{FLASH}:v:thinking"));
    spec.config.thinking_option_id = Some("low".into());
    assert_eq!(
        runtime(&client, &spec).await.unwrap(),
        (Some(FLASH.into()), Some("low".into()), Some(true))
    );
    spec.config.model = Some(format!("{FLASH}:v:"));
    spec.config.thinking_option_id = None;
    assert!(matches!(
        runtime(&client, &spec).await,
        Err(AgentSessionError::Rejected)
    ));

    // A level the model does not offer leaves the model at its own level.
    for (model, level, confirmed) in [
        (FLASH, "ultra", Some("default")),
        (FLASH, "thinking:ultra", Some("default")),
        (M3, "thinking:low", None),
        (M3, "fast", None),
    ] {
        spec.config.model = Some(model.into());
        spec.config.thinking_option_id = Some(level.into());

        let (selected, applied, _) = runtime(&client, &spec).await.unwrap();

        assert_eq!(selected.as_deref(), Some(model), "{model} {level}");
        assert_eq!(applied.as_deref(), confirmed, "{model} {level}");
    }
    spec.config.model = Some("m:minimax:MiniMax-M9".into());
    spec.config.thinking_option_id = Some("low".into());
    assert!(matches!(
        runtime(&client, &spec).await,
        Err(AgentSessionError::Rejected)
    ));
}

#[test]
fn the_thinking_toggle_must_be_a_boolean() {
    let config = |value: Value| StoredAgentConfig {
        feature_values: Some(std::collections::BTreeMap::from([(
            "thinking_mode".into(),
            value,
        )])),
        ..StoredAgentConfig::default()
    };

    assert!(config::validate(&config(json!(false))).is_ok());
    assert!(matches!(
        config::validate(&config(json!("on"))),
        Err(AgentSessionError::Rejected)
    ));
}

#[test]
fn resolve_orders_candidates_by_toggle_stored_variant_and_current_value() {
    let native = json!({"currentValue":format!("{M3}:v:"),"options":[
        {"value":format!("{FLASH}:v:"),"name":"M3.1-Flash"},
        {"value":format!("{FLASH}:v:thinking"),"name":"M3.1-Flash \u{b7} thinking"},
        {"value":"plain","name":"Plain"}]});
    let off = format!("{FLASH}:v:");
    let on = format!("{FLASH}:v:thinking");
    let resolve = |model, level, thinking| catalog::resolve(&native, model, level, thinking);
    let selection = |models: &[&String], effort: Option<&str>| catalog::Selection {
        models: models.iter().map(|model| (*model).clone()).collect(),
        effort: effort.map(str::to_owned),
    };

    assert_eq!(
        resolve(Some(FLASH), None, None).unwrap(),
        selection(&[&off, &on], None)
    );
    assert_eq!(
        resolve(Some(FLASH), Some("max"), Some(true)).unwrap(),
        selection(&[&on, &off], Some("max"))
    );
    assert_eq!(
        resolve(Some(on.as_str()), None, Some(false)).unwrap(),
        selection(&[&off, &on], None)
    );
    assert_eq!(
        resolve(Some(FLASH), Some("thinking:max"), None).unwrap(),
        selection(&[&on, &off], Some("max"))
    );
    assert_eq!(
        resolve(Some(FLASH), Some("thinking"), Some(false)).unwrap(),
        selection(&[&off, &on], None)
    );
    assert_eq!(
        resolve(Some(on.as_str()), Some("high"), None).unwrap(),
        selection(&[&on], Some("high"))
    );
    assert_eq!(
        resolve(Some("plain"), Some("off"), Some(true)).unwrap(),
        selection(&[&"plain".to_owned()], Some("off"))
    );
    assert_eq!(
        resolve(None, None, None).unwrap(),
        catalog::Selection::default()
    );
    assert!(matches!(
        resolve(None, Some("low"), None),
        Err(AgentSessionError::Rejected)
    ));
}

#[tokio::test]
async fn a_stored_default_level_opens_a_route_that_offers_only_concrete_levels() {
    let (root, client, mut spec) = fixture();
    std::fs::write(root.path().join("scenario"), "direct-api-key").unwrap();

    let details = client.discover(&spec.cwd).await.unwrap();
    let mut confirmed = Vec::new();
    for level in ["default", "low"] {
        spec.config.thinking_option_id = Some(level.into());
        confirmed.push(runtime(&client, &spec).await.unwrap().1);
    }

    let flash = &details.models[0];
    let levels: Vec<_> = flash["thinkingOptions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|option| option["id"].as_str().unwrap())
        .collect();
    assert_eq!(levels, ["low", "high"]);
    assert_eq!(flash["defaultThinkingOptionId"], "high");
    assert_eq!(confirmed, [Some("high".to_owned()), Some("low".to_owned())]);
    let requests = std::fs::read_to_string(root.path().join("requests.jsonl")).unwrap();
    assert!(!requests.contains(r#""value": "default""#), "{requests}");
}
