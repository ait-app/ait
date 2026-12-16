use super::*;
use serde_json::Value;

fn permissions_request(permissions: &Value) -> Value {
    json!({"workspaceId":WORKSPACE,"permissions":permissions})
}

#[test]
fn setup_stores_default_permissions_and_normalizes_mode() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let mut request = setup(WORKSPACE);
    request["execution"]["provider"] = json!("codex");
    request["execution"]["modeId"] = json!("full-access");
    let created = state.execute("bot.setup.request", request.clone()).unwrap();
    assert_eq!(created["bot"]["execution"]["modeId"], Value::Null);
    assert_eq!(
        created["bot"]["permissions"]["groups"],
        json!([
            "observe",
            "create_agents",
            "manage_agents",
            "stop",
            "schedules"
        ])
    );
    assert!(created["bot"].get("workspaces").is_none());
    assert_eq!(
        state.execute("bot.setup.request", request).unwrap()["created"],
        false
    );
}

#[test]
fn setup_with_permissions_is_idempotent_only_for_equal_normalized_permissions() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    let mut request = setup(WORKSPACE);
    request["permissions"] = json!({"groups":["scripts"],"modes":{"test":["auto"]}});
    let created = state.execute("bot.setup.request", request.clone()).unwrap();
    assert_eq!(
        created["bot"]["permissions"]["groups"],
        json!(["observe", "scripts"])
    );
    assert_eq!(
        state.execute("bot.setup.request", request).unwrap()["created"],
        false
    );
    assert_eq!(
        state.execute("bot.setup.request", setup(WORKSPACE)),
        Err(ErrorCode::BotConflict)
    );
    let mut invalid = setup(OTHER_WORKSPACE);
    invalid["permissions"] = json!({"groups":[],"modes":{"test":[]}});
    assert_eq!(
        state.execute("bot.setup.request", invalid),
        Err(ErrorCode::InvalidMessage)
    );
}

#[test]
fn update_normalizes_mode_to_null() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let updated = state
        .execute(
            "bot.update.request",
            json!({"workspaceId":WORKSPACE,"execution":{"provider":"codex","model":null,"modeId":"auto","thinking":null}}),
        )
        .unwrap();
    assert_eq!(updated["bot"]["execution"]["modeId"], Value::Null);
}

#[test]
fn permissions_update_is_validated_persisted_and_refused_after_removal() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    state
        .execute("bot.setup.request", setup(WORKSPACE))
        .unwrap();
    let updated = state
        .execute(
            "bot.permissions.update.request",
            permissions_request(&json!({"groups":["terminals"],"modes":{},"agentConfigs":[]})),
        )
        .unwrap();
    assert_eq!(updated["appliesToNextTurn"], true);
    assert_eq!(
        updated["bot"]["permissions"]["groups"],
        json!(["observe", "terminals"])
    );
    let mut reloaded = fixture.state();
    let got = reloaded
        .execute("bot.get.request", json!({"workspaceId":WORKSPACE}))
        .unwrap();
    assert_eq!(got["bot"]["permissions"], updated["bot"]["permissions"]);

    assert_eq!(
        reloaded.execute(
            "bot.permissions.update.request",
            permissions_request(&json!({"groups":[],"modes":{"codex":[]}})),
        ),
        Err(ErrorCode::InvalidMessage)
    );
    reloaded
        .execute("bot.remove.request", json!({"workspaceId":WORKSPACE}))
        .unwrap();
    assert_eq!(
        reloaded.execute(
            "bot.permissions.update.request",
            permissions_request(&json!({"groups":[],"modes":{}})),
        ),
        Err(ErrorCode::BotNotFound)
    );
}

#[test]
fn any_provider_can_back_the_bot() {
    let fixture = Fixture::new();
    let mut state = fixture.state();
    for (workspace, provider) in [(WORKSPACE, "minimax"), (OTHER_WORKSPACE, "opencode")] {
        let mut request = setup(workspace);
        request["execution"]["provider"] = json!(provider);
        let created = state.execute("bot.setup.request", request).unwrap();
        assert_eq!(created["created"], true);
    }

    let legacy = Fixture::new();
    let mut state = legacy.state();
    let mut request = setup(WORKSPACE);
    request["execution"]["provider"] = json!("minimax");
    state.execute("bot.setup.request", request).unwrap();
    let mut reloaded = legacy.state();
    let opened = reloaded
        .execute(
            "bot.conversation.open.request",
            json!({"workspaceId":WORKSPACE}),
        )
        .unwrap();
    reloaded
        .execute(
            "bot.message.send.request",
            json!({"workspaceId":WORKSPACE,"conversationId":opened["conversation"]["id"],
                "messageId":"m1","text":"hi"}),
        )
        .unwrap();
    assert_eq!(reloaded.ready().unwrap().len(), 1);
}

#[test]
fn saved_permissions_are_normalized_on_load() {
    let fixture = Fixture::new();
    let mut request = setup(WORKSPACE);
    request["permissions"] = json!({"groups":["agents"],"modes":{"codex":["auto"]}});
    fixture
        .state()
        .execute("bot.setup.request", request.clone())
        .unwrap();
    let mut saved = fixture.store.catalog().unwrap();
    saved.bots[0]
        .permissions
        .groups
        .insert(domain::bot::permissions::ToolGroup::Workspaces);
    saved.bots[0]
        .permissions
        .modes
        .insert("codex".into(), vec!["auto".into(), "read-only".into()]);
    fixture.store.save_catalog(&saved).unwrap();

    let mut state = fixture.state();

    let view = state
        .execute("bot.get.request", json!({"workspaceId":WORKSPACE}))
        .unwrap();
    assert_eq!(
        view["bot"]["permissions"],
        json!({"groups":["observe","create_agents","manage_agents"],"modes":{"codex":["auto"]}})
    );
    assert_eq!(
        state.execute("bot.setup.request", request).unwrap()["created"],
        false
    );
}

#[test]
fn legacy_mode_is_normalized_on_load_and_identical_setup_is_idempotent() {
    let fixture = Fixture::new();
    let mut request = setup(WORKSPACE);
    request["execution"]["provider"] = json!("codex");
    fixture
        .state()
        .execute("bot.setup.request", request.clone())
        .unwrap();
    let mut legacy = fixture.store.catalog().unwrap();
    legacy.bots[0].execution.mode_id = Some("full-access".into());
    fixture.store.save_catalog(&legacy).unwrap();

    let mut state = fixture.state();

    assert_eq!(state.catalog.bots[0].execution.mode_id, None);
    assert_eq!(
        state.execute("bot.setup.request", request).unwrap()["created"],
        false
    );
}

#[test]
fn exact_agent_configs_round_trip_and_can_be_cleared_after_restart() {
    let fixture = Fixture::new();
    let mut request = setup(WORKSPACE);
    let config = json!({"provider":"codex","model":"vendor/model","modeId":"auto",
        "thinkingOptionId":"high","featureValues":{"fast_mode":false}});
    let mut permissions = json!({"groups":["observe","create_agents"],"modes":{},
        "agentConfigs":[config]});
    request["permissions"] = permissions.clone();
    fixture
        .state()
        .execute("bot.setup.request", request)
        .unwrap();

    let mut state = fixture.state();
    let get = |state: &mut crate::state::State| {
        state
            .execute("bot.get.request", json!({"workspaceId":WORKSPACE}))
            .unwrap()
    };
    assert_eq!(get(&mut state)["bot"]["permissions"], permissions);
    let mut duplicate = permissions.clone();
    duplicate["agentConfigs"] = json!([config, config]);
    assert_eq!(
        state.execute(
            "bot.permissions.update.request",
            permissions_request(&duplicate)
        ),
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(get(&mut state)["bot"]["permissions"], permissions);
    let legacy = json!({"groups":["create_agents"],"modes":{"codex":["auto"]}});
    assert_eq!(
        state.execute(
            "bot.permissions.update.request",
            permissions_request(&legacy)
        ),
        Err(ErrorCode::InvalidMessage)
    );
    permissions["agentConfigs"] = json!([]);
    state
        .execute(
            "bot.permissions.update.request",
            permissions_request(&permissions),
        )
        .unwrap();
    assert_eq!(get(&mut fixture.state())["bot"]["permissions"], permissions);
}
