use super::*;

#[tokio::test]
async fn provider_usage_preserves_unknown_model_health_in_the_scoped_root() {
    let scoped = Scoped::start().await;
    scoped.setup(json!({"groups":["observe"],"modes":{}})).await;
    let bot = scoped.bot_credential();
    let child = scoped.subtree_agent().await;
    let subtree = scoped.subtree_credential(&child);

    for credential in [&bot, &subtree] {
        let response = scoped
            .call(
                credential,
                None,
                "provider_usage_get",
                json!({"provider":"codex","model":"unmapped/exact-model"}),
            )
            .await;
        assert!(succeeded(&response), "{response}");
        let usage = structured(&response);
        assert_eq!(usage["provider"], "codex");
        assert_eq!(usage["model"], "unmapped/exact-model");
        assert_eq!(usage["cwd"], json!(scoped.cwd));
        assert_eq!(usage["mapping"]["status"], "unknown");
        assert_eq!(usage["health"]["status"], "unknown");
        assert!(usage["pools"].is_array());
        assert!(usage["unmappedWindows"].is_array());
        let text: Value =
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(text, *usage);
    }
    scoped.stop().await;
}

#[tokio::test]
async fn provider_usage_inherits_host_caller_directory_and_accepts_an_explicit_override() {
    let scoped = Scoped::start().await;
    let agent = scoped
        .agent_in(&scoped.other, &scoped.other_cwd, json!({}), None)
        .await;

    for (arguments, expected_cwd) in [
        (json!({"provider":"codex"}), &scoped.other_cwd),
        (json!({"provider":"codex","cwd":scoped.cwd}), &scoped.cwd),
    ] {
        let response = scoped
            .call(TOKEN, Some(&agent), "provider_usage_get", arguments)
            .await;
        assert!(succeeded(&response), "{response}");
        assert_eq!(structured(&response)["cwd"], json!(expected_cwd));
        if expected_cwd == &scoped.cwd {
            assert_eq!(structured(&response)["scope"], "workspace");
        }
    }
    scoped.stop().await;
}

#[tokio::test]
async fn model_listing_inherits_host_caller_directory_and_accepts_an_explicit_override() {
    let scoped = Scoped::start().await;
    // The offline Codex lists these models only where the file is.
    let model = |id: &str| {
        json!({"id":id,"model":id,"displayName":id,"isDefault":id == "offline-model",
            "hidden":false,"description":"Offline fixture","serviceTiers":[],
            "supportedReasoningEfforts":[{"reasoningEffort":"high","description":"High effort"}],
            "defaultReasoningEffort":"high"})
    };
    std::fs::write(
        scoped.other_cwd.join("speed-models.json"),
        json!({"data":[model("offline-model"),model("directory-model")],"nextCursor":null})
            .to_string(),
    )
    .unwrap();
    let agent = scoped
        .agent_in(&scoped.other, &scoped.other_cwd, json!({}), None)
        .await;

    for (arguments, listed) in [
        (json!({"provider":"codex"}), true),
        (json!({"provider":"codex","cwd":scoped.cwd}), false),
    ] {
        let response = scoped
            .call(TOKEN, Some(&agent), "provider_model_list", arguments)
            .await;
        assert!(succeeded(&response), "{response}");
        let models = structured(&response)["models"].as_array().unwrap();
        assert_eq!(
            models.iter().any(|model| model["id"] == "directory-model"),
            listed,
            "{response}"
        );
    }
    scoped.stop().await;
}

#[tokio::test]
async fn scoped_tools_hide_directory_arguments_and_keep_bot_only_ticket_assignment() {
    let scoped = Scoped::start().await;
    scoped
        .setup(json!({"groups":["observe","agents","schedules","terminals"],"modes":{"codex":["auto"]}}))
        .await;
    let bot = scoped.bot_credential();
    let child = scoped.subtree_agent().await;
    let subtree = scoped.subtree_credential(&child);

    for credential in [TOKEN, bot.as_str(), subtree.as_str()] {
        let listed: Value = scoped
            .post(credential, None, "tools/list", json!({}))
            .await
            .json()
            .await
            .unwrap();
        let tools = listed["result"]["tools"].as_array().unwrap();
        for name in [
            "agent_create",
            "terminal_create",
            "terminal_list",
            "schedule_create",
            "schedule_update",
            "provider_model_list",
            "provider_usage_get",
            "provider_get",
        ] {
            let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
            let properties = &tool["inputSchema"]["properties"];
            assert_eq!(
                properties.get("cwd").is_some(),
                credential == TOKEN,
                "{name}"
            );
            if name == "agent_create" {
                assert_eq!(properties.get("ticketId").is_some(), credential == bot);
                let description = tool["description"].as_str().unwrap();
                assert!(description.contains("provider_usage_get"));
                assert!(description.contains("unknown health is not healthy"));
                assert!(description.contains("do not automatically switch models"));
            }
            if credential != TOKEN && !name.starts_with("schedule_") {
                assert!(tool["description"].as_str().unwrap().contains("Omit cwd"));
            }
        }
    }
    scoped.stop().await;
}

#[tokio::test]
async fn scoped_agent_creation_recovers_from_directory_and_model_argument_errors() {
    let scoped = Scoped::start().await;
    scoped
        .setup(json!({"groups":["observe","agents","terminals"],"modes":{"codex":["auto"]}}))
        .await;
    let bot = scoped.bot_credential();
    for (tool, arguments) in [
        ("terminal_create", json!({"cwd":scoped.cwd})),
        (
            "provider_model_list",
            json!({"provider":"codex","cwd":scoped.cwd}),
        ),
        (
            "provider_usage_get",
            json!({"provider":"codex","cwd":scoped.cwd}),
        ),
    ] {
        let denied = scoped.call(&bot, None, tool, arguments).await;
        assert_eq!(denied["error"]["code"], -32602, "{denied}");
        assert!(
            denied["error"]["message"]
                .as_str()
                .unwrap()
                .contains("omit cwd")
        );
    }
    let mut arguments = json!({"provider":"codex","title":"Inspect errors","initialPrompt":"work","cwd":scoped.cwd});
    let directory_error = scoped
        .call(&bot, None, "create_agent", arguments.clone())
        .await;
    assert_eq!(directory_error["error"]["code"], -32602);
    assert!(
        directory_error["error"]["message"]
            .as_str()
            .unwrap()
            .contains("omit cwd")
    );

    arguments.as_object_mut().unwrap().remove("cwd");
    let model_error = scoped
        .call(&bot, None, "agent_create", arguments.clone())
        .await;
    assert_eq!(model_error["error"]["code"], -32602);
    assert!(
        model_error["error"]["message"]
            .as_str()
            .unwrap()
            .contains("provider/model")
    );
    let models = scoped
        .call(
            &bot,
            None,
            "provider_model_list",
            json!({"provider":"codex"}),
        )
        .await;
    let listed = &structured(&models)["models"][0];
    assert_eq!(
        listed["providerModel"],
        format!("codex/{}", listed["id"].as_str().unwrap()),
        "{models}"
    );
    arguments["provider"] = json!("codex/offline-model");
    let created = scoped.call(&bot, None, "agent_create", arguments).await;
    assert!(structured(&created)["agent"]["id"].is_string(), "{created}");
    scoped.stop().await;
}
