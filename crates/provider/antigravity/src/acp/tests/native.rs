//! Identical adapter scenario against the real CLI recorder and the offline stdio peer.

use std::path::Path;

use provider_core::protocol::prompt::PromptImage;
use provider_native::replay::{Recording, StdioPeer};

use super::*;

const TEXT: &str =
    "Remember the code ACP_NATIVE_271. Reply with exactly that code. Do not use tools.";
const RECALL: &str = "Repeat the code I asked you to remember. Do not use tools.";

async fn scenario(peer: &StdioPeer) {
    let mut client = AntigravityClient::new(peer.program().to_owned())
        .with_image_directory(Path::new(peer.cwd()).join("images"));
    // This recording covers ACP only. Never discover a real user's native side channel while
    // replaying a fake CLI; the live recorder passes the real HOME to its native child below.
    client.environment =
        AgentEnvironment::try_from(BTreeMap::from([("HOME".to_owned(), peer.cwd().to_owned())]))
            .unwrap();
    let mut spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: peer.cwd().to_owned(),
        config: StoredAgentConfig {
            model: Some("gemini-3.8-flash".to_owned()),
            thinking_option_id: Some("low".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = open(&client, &spec, None).await.unwrap();
    let handle = session.persistence().unwrap();
    for text in [TEXT, RECALL] {
        session.start_turn(text, &spec.config).await.unwrap();
        let events = finish(&mut session).await;
        assert!(
            matches!(events.last(),Some(AgentTurnEvent::Completed(Some(text))) if text.contains("ACP_NATIVE_271")),
            "{:?}",
            session.failure_message()
        );
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(event, AgentTurnEvent::RequestUsage(_)))
                .count(),
            1
        );
    }
    spec.config.mode_id = Some("plan".to_owned());
    session.start_turn(RECALL, &spec.config).await.unwrap();
    assert!(
        matches!(finish(&mut session).await.last(),Some(AgentTurnEvent::Completed(Some(text))) if text.contains("ACP_NATIVE_271"))
    );
    assert_eq!(session.persistence().unwrap().session_id, handle.session_id);
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let mut session = open(&client, &spec, Some(&handle)).await.unwrap();
    let prompt = AgentPrompt { text:"This is a small test image. Reply IMAGE_RECEIVED. Do not use tools.".to_owned(),
        images:vec![PromptImage { mime_type:"image/png".to_owned(),
            data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKd0AAAAASUVORK5CYII=".to_owned() }],
        client_message_id:Some("native-image".to_owned()),..Default::default() };
    session.start_input(&prompt, &spec.config).await.unwrap();
    let events = finish(&mut session).await;
    assert!(
        matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
        "{:?}",
        session.failure_message()
    );
    assert!(events.iter().any(|event|matches!(event,AgentTurnEvent::Timeline(item) if item.item["clientMessageId"] == "native-image" && item.item["imageSources"].as_array().is_some_and(|items|items.len()==1))));
    session.close().await.unwrap();
    // These opens acknowledge all native modes; only explicit Full Access gets the flag.
    for mode in ["accept-edits", "full-access"] {
        spec.config.mode_id = Some(mode.to_owned());
        let mut session = open(&client, &spec, Some(&handle)).await.unwrap();
        assert_eq!(session.runtime().mode_id.as_deref(), Some(mode));
        if mode == "full-access" {
            std::fs::write(Path::new(peer.cwd()).join("marker.txt"), "ACP_MARKER").unwrap();
            session.start_turn("Read marker.txt with the file reading tool. Create result.txt containing ACP_FILE_OK using the file writing tool. Then invoke exactly one native subagent to reply ACP_CHILD_OK without using tools. Reply ACP_TOOLS_OK after it completes.",&spec.config).await.unwrap();
            let events = finish(&mut session).await;
            assert!(
                matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
                "{:?}",
                session.failure_message()
            );
            for kind in ["read", "write", "sub_agent"] {
                assert!(events.iter().any(|event|matches!(event,AgentTurnEvent::Timeline(item) if item.item["type"] == "tool_call" && item.item["detail"]["type"] == kind && item.item["status"] == "completed")),"missing {kind}");
            }
        }
        session.close().await.unwrap();
    }
}

#[tokio::test]
#[ignore = "requires authenticated native AGY; records five prompts in a temporary workspace"]
async fn record_native_acp() {
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit official CLI under test");
    let output = std::env::var("AIT_AGY_RECORDING").expect("private recording output path");
    let home = std::env::var("HOME").unwrap();
    let peer = StdioPeer::record(
        "agy",
        Path::new(&output),
        &Recording {
            program: Path::new(&program),
            substitutions: &[("{{home}}", &home)],
            environment: &[("HOME", &home)],
            redact: &["availableCommands", "tier"],
            meta: &json!({"provider":"antigravity","protocol":"acp","cliVersion":"1.5.18","platform":"linux-x86_64",
            "scenario":"multi-turn, mode change, close/resume, image, file tools, native subagent",
            "knownLimitations":"ACP omits native subagent conversation ID and log URI"}),
        },
    );
    scenario(&peer).await;
}

#[tokio::test]
async fn replay_native_acp() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/fixtures/acp-native.ndjson");
    let peer = StdioPeer::replay("agy", &path, &[("{{home}}", "/tmp/ait-native-home")]);
    scenario(&peer).await;
    peer.assert_replayed();
}

/// Release gate: a native child's approval must reach the parent's owned ACP reader.
/// This uses an empty workspace and permits only the requested `pwd` command, once.
#[tokio::test]
#[ignore = "requires authenticated AGY and AIT_AGY_TEST_MODEL; starts one native child"]
async fn native_child_approval_reaches_acp() {
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit official CLI under test");
    let model = std::env::var("AIT_AGY_TEST_MODEL").expect("explicit available native model");
    let directory = tempfile::tempdir().unwrap();
    let client = AntigravityClient::new(program.into());
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: directory.path().to_str().unwrap().to_owned(),
        config: StoredAgentConfig {
            model: Some(model),
            mode_id: Some("default".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn(
            "Integration test in this empty temporary workspace. Invoke exactly one native self \
             subagent using invoke_subagent. Its only task is to run the shell command pwd. \
             Wait for that child. Do not run the command yourself, launch another CLI, or modify \
             files. Keep native permissions enabled.",
            &spec.config,
        )
        .await
        .unwrap();
    // Observe events rather than sleeping; retain cleanup even when the native gate fails.
    let observation = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let event = next(&mut session).await;
            if let AgentTurnEvent::PermissionRequested(request) = event {
                return Some(request);
            }
            if turn::terminal(&event) {
                return None;
            }
        }
    })
    .await;
    let mut completed = false;
    if let Ok(Some(request)) = &observation
        && request["input"]["CommandLine"] == "pwd"
    {
        // Without an explicit action, the shared resolver selects native allow_once only.
        session
            .respond_permission(
                request["id"].as_str().unwrap(),
                &json!({"behavior":"allow"}),
            )
            .await
            .unwrap();
        completed = tokio::time::timeout(Duration::from_secs(90), finish(&mut session))
            .await
            .is_ok_and(|events| matches!(events.last(), Some(AgentTurnEvent::Completed(_))));
    }
    let cleanup = session.close().await;
    assert!(
        matches!(observation, Ok(Some(_))),
        "native child approval was not delivered through ACP; release gate remains closed"
    );
    assert!(
        completed,
        "native child did not finish after its scoped approval"
    );
    cleanup.unwrap();
}

/// Release gate: a native `ask_question` must reach the user as a question form and its answer
/// must return to AGY. Uses an empty workspace and asks for no tool other than the question.
#[tokio::test]
#[ignore = "requires authenticated AGY and AIT_AGY_TEST_MODEL; asks one native question"]
async fn native_question_reaches_acp() {
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit official CLI under test");
    let model = std::env::var("AIT_AGY_TEST_MODEL").expect("explicit available native model");
    let directory = tempfile::tempdir().unwrap();
    let client = AntigravityClient::new(program.into());
    let spec = AgentSessionSpec {
        provider: PROVIDER.to_owned(),
        cwd: directory.path().to_str().unwrap().to_owned(),
        config: StoredAgentConfig {
            model: Some(model),
            mode_id: Some("default".to_owned()),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn(
            "Integration test in this empty temporary workspace. Call your ask_question tool \
             exactly once with one single-choice question, Which language do you prefer?, and \
             the two options Rust and Go. Use no other tool. After I answer, reply with exactly \
             the option I chose.",
            &spec.config,
        )
        .await
        .unwrap();
    // Observe events rather than sleeping; retain cleanup even when the native gate fails.
    let observation = tokio::time::timeout(Duration::from_secs(90), async {
        loop {
            let event = next(&mut session).await;
            if let AgentTurnEvent::PermissionRequested(request) = event {
                return Some(request);
            }
            if turn::terminal(&event) {
                return None;
            }
        }
    })
    .await;
    let mut answered = None;
    if let Ok(Some(request)) = &observation
        && request["kind"] == "question"
    {
        let question = &request["input"]["questions"][0];
        let mut answers = serde_json::Map::new();
        answers.insert(question["header"].as_str().unwrap().to_owned(), json!("Go"));
        session
            .respond_permission(
                request["id"].as_str().unwrap(),
                &json!({"behavior":"allow","updatedInput":{"answers":answers}}),
            )
            .await
            .unwrap();
        answered = tokio::time::timeout(Duration::from_secs(90), finish(&mut session))
            .await
            .ok()
            .and_then(|events| match events.last() {
                Some(AgentTurnEvent::Completed(text)) => text.clone(),
                _ => None,
            });
    }
    let cleanup = session.close().await;
    let request = observation.ok().flatten();
    assert_eq!(
        request.as_ref().map(|request| &request["kind"]),
        Some(&json!("question")),
        "native ask_question was not delivered as a form through ACP: {request:?}"
    );
    let question = &request.as_ref().unwrap()["input"]["questions"][0];
    assert_eq!(
        question["options"],
        json!([{"label":"Rust"},{"label":"Go"}]),
        "native question was not folded into one host question: {question}"
    );
    assert!(
        answered.as_deref().is_some_and(|text| text.contains("Go")),
        "native turn did not continue with the chosen option: {answered:?}"
    );
    cleanup.unwrap();
}

/// Real same-process observation, registry descriptors and independent child transcript.
#[tokio::test]
#[ignore = "requires authenticated AGY 1.5.16 or newer and creates one temporary native child"]
async fn native_harness_discovers_child_and_history() {
    let directory = tempfile::tempdir().unwrap();
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit official CLI under test");
    let model = std::env::var("AIT_AGY_TEST_MODEL").expect("explicit model under test");
    let client = AntigravityClient::new(program.into());
    let spec = AgentSessionSpec {
        provider: PROVIDER.into(),
        cwd: directory.path().to_str().unwrap().into(),
        config: StoredAgentConfig {
            model: Some(model),
            ..Default::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let mut session = open(&client, &spec, None).await.unwrap();
    assert!(
        session.harness.is_some(),
        "owned native endpoint did not bind"
    );
    session.start_turn("Invoke exactly one native self subagent with role harness-observer-test. Ask it to reply CHILD_HISTORY_OK without tools. Wait for it to finish and then reply ROOT_DONE. Do not run any shell commands.", &spec.config).await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(120), async {
        let mut completed = false;
        let mut history = false;
        let mut child_terminal = false;
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                match event {
                    AgentTurnEvent::Completed(_) => completed = true,
                    AgentTurnEvent::Failed => {
                        panic!("native turn failed: {:?}", session.failure_message())
                    }
                    AgentTurnEvent::Subagent(
                        provider_core::ports::controls::SubagentEvent::Timeline { entry, .. },
                    ) => {
                        history |= entry.item["text"]
                            .as_str()
                            .is_some_and(|text| text.contains("CHILD_HISTORY_OK"));
                    }
                    AgentTurnEvent::Subagent(
                        provider_core::ports::controls::SubagentEvent::Upsert(child),
                    ) => {
                        assert_eq!(child.parent_id, session.id);
                        child_terminal |= child.descriptor["status"] == "completed";
                    }
                    _ => {}
                }
                if completed && history && child_terminal {
                    break;
                }
            } else {
                tokio::task::yield_now().await;
            }
        }
    })
    .await;
    let children = session.subagents();
    session.close().await.unwrap();
    assert!(
        result.is_ok(),
        "native observation timed out; children={children:?}"
    );
    assert_eq!(children.len(), 1);
}

#[tokio::test]
#[ignore = "requires authenticated AGY 1.5.16 or newer; validates native guidance and single-child cancellation"]
async fn native_child_stop_preserves_sibling_and_parent() {
    use provider_core::ports::controls::{
        ChildControlOutcome, ChildStopOutcome, PermissionRequester,
    };
    let directory = tempfile::tempdir().unwrap();
    let (client, spec) = native_spec(directory.path());
    let mut session = open(&client, &spec, None).await.unwrap();
    assert!(session.harness.is_some());
    session.start_turn("Integration test: invoke exactly two native self subagents in parallel, roles alpha and beta. Each must run exactly pwd via run_command then reply CHILD_DONE. Keep permissions enabled; the test controller will approve one and cancel the other. Never replace or retry a cancelled child. Wait for both to settle then reply ROOT_CONTINUED. Do not run commands yourself or use any external agent/CLI.", &spec.config).await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(120), async {
        let mut stop = None;
        let mut target = None;
        let mut stopped = false;
        let mut parent = false;
        let mut approved = false;
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                assert_root_tool_owner(&event);
                match event {
                    AgentTurnEvent::ChildControl { token, outcome }
                        if Some(&token) == stop.as_ref() =>
                    {
                        assert_eq!(
                            outcome,
                            ChildControlOutcome::Stop(Ok(ChildStopOutcome::Cancelled))
                        );
                        stopped = true;
                    }
                    AgentTurnEvent::Completed(Some(text)) => {
                        parent = text.contains("ROOT_CONTINUED");
                    }
                    AgentTurnEvent::Failed => {
                        panic!("native failed: {:?}", session.failure_message())
                    }
                    _ => {}
                }
            }
            let requests = session.pending_permissions();
            let owned = requests
                .iter()
                .filter_map(|request| {
                    let request_id = request["id"].as_str()?;
                    match session.permission_requester(request_id) {
                        PermissionRequester::Child(child)
                            if request["input"]["CommandLine"] == "pwd" =>
                        {
                            Some((request_id.to_owned(), child))
                        }
                        _ => None,
                    }
                })
                .collect::<Vec<_>>();
            if stop.is_none() && owned.len() == 2 {
                let child = &owned[0].1;
                session
                    .begin_child_guide(
                        child,
                        "Test guidance: keep the same task and do not create replacement children.",
                    )
                    .unwrap();
                stop = Some(session.begin_child_stop(child).unwrap().token);
                target = Some(child.clone());
            }
            if stopped
                && !approved
                && let Some((request, _)) = owned
                    .iter()
                    .find(|(_, child)| Some(child) != target.as_ref())
            {
                session
                    .respond_permission(request, &json!({"behavior":"allow"}))
                    .await
                    .unwrap();
                approved = true;
            }
            let children = session.subagents();
            let canceled = children.iter().any(|child| {
                Some(&child.id) == target.as_ref() && child.descriptor["status"] == "canceled"
            });
            let sibling = children.iter().any(|child| {
                Some(&child.id) != target.as_ref() && child.descriptor["status"] == "completed"
            });
            if parent && stopped && approved && canceled && sibling {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    let children = session.subagents();
    session.close().await.unwrap();
    assert!(
        result.is_ok(),
        "control isolation timed out; children={children:?}"
    );
}

fn native_spec(cwd: &Path) -> (AntigravityClient, AgentSessionSpec) {
    let program = std::env::var("AIT_AGY_TEST_BIN").expect("explicit CLI");
    let model = std::env::var("AIT_AGY_TEST_MODEL").expect("explicit model");
    (
        AntigravityClient::new(program.into()),
        AgentSessionSpec {
            provider: PROVIDER.into(),
            cwd: cwd.to_str().unwrap().into(),
            config: StoredAgentConfig {
                model: Some(model),
                ..Default::default()
            },
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        },
    )
}

fn assert_root_tool_owner(event: &AgentTurnEvent) {
    if let AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } = event
        && entry.item["type"] == "tool_call"
        && let Some((prefix, _)) = entry.item["callId"]
            .as_str()
            .and_then(|call| call.split_once(':'))
    {
        assert!(
            uuid::Uuid::parse_str(prefix).is_err(),
            "child tool leaked to parent"
        );
    }
}

#[tokio::test]
#[ignore = "requires authenticated native AGY and explicitly consumes one image turn"]
async fn native_image_input_is_accepted() {
    let directory = tempfile::tempdir().unwrap();
    let (client, spec) = native_spec(directory.path());
    let client = client.with_image_directory(directory.path().join("images"));
    let mut session = open(&client, &spec, None).await.unwrap();
    let prompt = AgentPrompt {
        text: "Name the solid color in the attached image. Reply with exactly one uppercase color word. Do not use tools.".into(),
        images: vec![PromptImage { mime_type:"image/png".into(), data:"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGP4z8BAEiJN9aiG0VBiGEpJAwCQ+f8B0adKSwAAAABJRU5ErkJggg==".into() }],
        client_message_id:Some("native-image-color".into()), ..Default::default()
    };
    session.start_input(&prompt, &spec.config).await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(90), finish(&mut session)).await;
    session.close().await.unwrap();
    let events = result.expect("native image turn timed out");
    assert!(
        matches!(events.last(), Some(AgentTurnEvent::Completed(Some(text))) if text.trim().eq_ignore_ascii_case("red"))
    );
    assert!(events.iter().any(|event| matches!(event, AgentTurnEvent::Timeline(entry)
        if entry.item["clientMessageId"]=="native-image-color" && entry.item["imageSources"].as_array().is_some_and(|images| images.len()==1))));
}

#[tokio::test]
#[ignore = "requires authenticated native AGY; verifies one child tool through the real registry and immutable Timeline"]
async fn native_child_tools_persist_once_without_failing_the_parent() {
    use domain::agent_runtime::observation::ObservedStatus;
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("marker.txt"), "NATIVE_TOOL_OK").unwrap();
    let (client, spec) = native_spec(directory.path());
    let registry = FileBackedAgentRuntimeRegistry::new(directory.path().join("registry.json"));
    let timeline = provider::testing::memory_timeline().unwrap();
    let mut manager =
        Manager::new(AgentManager::new(Box::new(registry.clone())).with_timeline(timeline.clone()));
    manager.register(Box::new(client)).unwrap();
    manager.create("native-root", &spec).await.unwrap();
    manager.send("native-root", "Invoke exactly one native self subagent. Its task: use read_file once to read marker.txt in the current workspace, then reply CHILD_READ_DONE. Wait for it to finish, then reply ROOT_TOOL_DONE. Do not use shell or other tools yourself. Do not create additional children.").await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            manager.poll().await.unwrap();
            if manager.active_turn("native-root").is_none()
                && registry.list().unwrap().iter().any(|record| {
                    record
                        .observation
                        .as_ref()
                        .is_some_and(|observation| observation.status == ObservedStatus::Completed)
                })
            {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    let parent_complete = manager
        .last_message("native-root")
        .is_some_and(|text| text.contains("ROOT_TOOL_DONE"));
    manager.close_all().await.unwrap();
    result.expect("real registry child tool timed out");
    assert!(parent_complete, "native tool projection failed the parent");
    let records = registry.list().unwrap();
    let children = records
        .iter()
        .filter(|record| record.observation.is_some())
        .collect::<Vec<_>>();
    assert_eq!(children.len(), 1);
    let source = children[0].observation.as_ref().unwrap();
    assert!(source.ready);
    // Observed host IDs bind to the legacy native scope; the raw storage helper does not resolve
    // that binding like agent.timeline.get does.
    let scope = format!("subagent:{}:{}", source.root_agent_id, source.native_id);
    let (_, rows) = provider::testing::timeline_entries(&timeline, &scope).unwrap();
    let projected = rows
        .iter()
        .map(|row| json!({"type":row.item["type"],"name":row.item["name"],"status":row.item["status"]}))
        .collect::<Vec<_>>();
    assert_eq!(
        rows.iter()
            .filter(|row| row.item["type"] == "tool_call"
                && row.item["name"] == "read_file"
                && row.item["status"] == "completed")
            .count(),
        1,
        "native child {:?}; projected item kinds={projected:?}",
        source.native_id
    );
    let (_, root_rows) = provider::testing::timeline_entries(&timeline, "native-root").unwrap();
    assert!(!root_rows.iter().any(|row| row.item["name"] == "read_file"));
}
