use std::time::Duration;

use anyhow::{Context, Result, ensure};
use axum::response::IntoResponse as _;
use axum::{
    Json, Router,
    http::{HeaderMap, header},
    routing::post,
};
use provider_core::ports::agent_session::AgentTurnEvent as Event;
use provider_core::protocol::prompt::AgentPrompt;
use sha2::{Digest, Sha256};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use super::*;

mod context;
mod failures;
mod modes;
mod thinking;
mod workspace;

fn frame(delta: &Value, finish: &Value) -> String {
    let chunk = json!({"id":"chatcmpl-local","model":"fixture","created":1_234_567_890,"object":"chat.completion.chunk",
        "choices":[{"index":0,"delta":delta,"finish_reason":finish}]});
    format!("data: {chunk}\n\n")
}

fn call(name: &str, args: &Value) -> String {
    // Pi rejects duplicate invocation IDs across turns in the same session.
    let id = match name {
        "read_file" | "ls" => format!("call_{name}"),
        _ => Uuid::new_v4().to_string(),
    };
    let delta = json!({"role":"assistant","tool_calls":[{"index":0,"id":id,"type":"function","function":{"name":name,"arguments":args.to_string()}}]});
    frame(&delta, &Value::Null) + &frame(&json!({}), &json!("tool_calls"))
}

#[cfg(unix)]
const SCRIPT: &str = "printf ran > ran.txt; printf one; printf two >&2; exit 7";

fn reply(request: &Value) -> String {
    let messages = request["messages"].as_array().expect("chat messages");
    let last = messages.last().expect("user or tool");
    let input = last["content"].to_string();
    if context::summarizing(request) {
        return context::summary_reply(&input);
    }
    if input.contains("near-window") {
        return context::measured_reply("hello", 25000);
    }
    if input.contains("post-window") {
        return context::measured_reply("hello", 750);
    }
    match (last["role"].as_str(), last["tool_call_id"].as_str()) {
        #[cfg(unix)]
        (Some("user"), _) if input.contains("list directory") => {
            call("bash", &json!({"command":"ls -1"}))
        }
        #[cfg(unix)]
        (Some("user"), _) if input.contains("run command") => {
            call("bash", &json!({"command":SCRIPT}))
        }
        #[cfg(unix)]
        (Some("user"), _) if input.contains("stop command") => call(
            "bash",
            &json!({"command":"printf '%s' $$ > pid; while :; do :; done"}),
        ),
        (Some("user"), _) if input.contains("browse") => call("ls", &json!({})),
        (Some("tool"), Some("call_ls")) => call("find", &json!({"pattern":"*.txt"})),
        (Some("user"), _) if input.contains("create") => {
            call("write_file", &json!({"path":"new.txt","text":"hello"}))
        }
        (Some("user"), _) if input.contains("patch snippet") => call(
            "read_file",
            &json!({"path":"large.txt","offset":4101,"limit":1}),
        ),
        (Some("user"), _) if input.contains("edit") => {
            call("read_file", &json!({"path":"doc.txt"}))
        }
        (Some("user"), _) if input.contains("find") => {
            call("search_files", &json!({"query":"needle"}))
        }
        (Some("tool"), Some("call_read_file")) if input.contains("snippet before") => {
            let page: Value = serde_json::from_str(last["content"].as_str().expect("page text"))
                .expect("read result");
            assert_eq!(page["text"], "snippet before\r\n");
            assert_eq!(page["nextOffset"], 4102);
            call(
                "edit_file",
                &json!({"path":"large.txt","oldText":"snippet before",
                "newText":"snippet after","expectedRevision":page["revision"]}),
            )
        }
        (Some("tool"), Some("call_read_file")) => {
            let revision = format!("{:x}", Sha256::digest(b"before"));
            assert!(input.contains(&revision));
            call(
                "edit_file",
                &json!({"path":"doc.txt","text":"after","expectedRevision":revision}),
            )
        }
        _ => {
            frame(&json!({"role":"assistant","content":"he"}), &Value::Null)
                + &frame(&json!({"content":"llo"}), &Value::Null)
                + &frame(&json!({}), &json!("stop"))
        }
    }
}

struct Fixture {
    dir: TempDir,
    client: AitClient,
    spec: AgentSessionSpec,
    connection: Value,
    requests: mpsc::UnboundedReceiver<Value>,
}

impl Fixture {
    async fn new() -> Result<Self> {
        Self::with_model("fixture").await
    }

    async fn with_model(model: &'static str) -> Result<Self> {
        let dir = tempfile::tempdir()?;
        let cwd = dir.path().join("project");
        std::fs::create_dir(&cwd)?;
        std::fs::write(cwd.join("doc.txt"), "before")?;
        let client = AitClient::new(&dir.path().join("state"));
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let base_url = format!("http://{}/v1", listener.local_addr()?);
        let (tx, requests) = mpsc::unbounded_channel();
        let app = Router::new().route(
            "/v1/chat/completions",
            post(
                move |headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers[header::AUTHORIZATION], "Bearer fixture-secret");
                    assert_eq!(body["model"], model);
                    assert_eq!(body["stream"], true);
                    let last = body["messages"]
                        .as_array()
                        .and_then(|messages| messages.last())
                        .expect("latest prompt");
                    if context::summarizing(&body)
                        && last["content"].to_string().contains("hold-summary")
                    {
                        tx.send(body).expect("summary request observer");
                        return std::future::pending().await;
                    }
                    if last["content"].to_string().contains("pending_response") {
                        tx.send(body).expect("request observer");
                        return std::future::pending().await;
                    }
                    if last["content"].to_string().contains("bad_credentials") {
                        return (
                            axum::http::StatusCode::UNAUTHORIZED,
                            "invalid token fixture-secret",
                        )
                            .into_response();
                    }
                    if let Some(response) = failures::response(&body, &last["content"].to_string())
                    {
                        tx.send(body).expect("request observer");
                        return response;
                    }
                    let response = reply(&body) + "data: [DONE]\n\n";
                    tx.send(body).expect("request observer");
                    ([(header::CONTENT_TYPE, "text/event-stream")], response).into_response()
                },
            ),
        );
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("mock server");
        });
        let connection =
            json!({"name":"Local","baseUrl":base_url,"model":model,"apiKey":"fixture-secret"});
        assert!(!client.is_available().await?);
        let entries = client
            .model_connections(json!({"type":"save","connection":connection}))
            .await?;
        assert_eq!(entries.len(), 1);
        assert!(!json!(entries).to_string().contains("fixture-secret"));
        let spec = AgentSessionSpec {
            provider: PROVIDER.to_owned(),
            cwd: cwd.to_string_lossy().into_owned(),
            config: StoredAgentConfig {
                model: Some(entries[0]["id"].as_str().context("model id")?.to_owned()),
                ..StoredAgentConfig::default()
            },
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        Ok(Self {
            dir,
            client,
            spec,
            connection,
            requests,
        })
    }

    fn file(&self, name: &str) -> PathBuf {
        Path::new(&self.spec.cwd).join(name)
    }

    async fn open(&self) -> Result<Box<dyn AgentSession>> {
        Ok(self.client.create_session(&self.spec).await?)
    }
}

async fn next(session: &mut dyn AgentSession) -> Result<Event> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = session.poll_turn()? {
                return Ok(event);
            }
            tokio::task::yield_now().await;
        }
    })
    .await?
}

async fn permission(session: &mut dyn AgentSession) -> Result<Value> {
    loop {
        match next(session).await? {
            Event::PermissionRequested(request) => return Ok(request),
            Event::Failed | Event::Completed(_) | Event::Cancelled => {
                anyhow::bail!("Turn ended before approval")
            }
            _ => {}
        }
    }
}

async fn complete(session: &mut dyn AgentSession) -> Result<()> {
    let mut streamed = String::new();
    let mut final_text = None;
    loop {
        match next(session).await? {
            Event::Progress { entry, .. } if entry.item["type"] == "assistant_message" => {
                streamed.push_str(entry.item["text"].as_str().context("delta")?);
            }
            Event::Timeline(entry) if entry.item["type"] == "assistant_message" => {
                final_text = Some(entry.item["text"].clone());
            }
            Event::Completed(text) => {
                assert_eq!(streamed, "hello");
                assert_eq!(final_text, Some(json!("hello")));
                assert_eq!(text.as_deref(), Some("hello"));
                assert!(session.poll_turn()?.is_none());
                return Ok(());
            }
            Event::PermissionRequested(_) | Event::Failed | Event::Cancelled => {
                anyhow::bail!("Unexpected interaction or failure")
            }
            _ => {}
        }
    }
}

#[tokio::test]
async fn connections_are_private_and_deletion_invalidates_the_selected_id() -> Result<()> {
    let mut fixture = Fixture::new().await?;
    let client = &fixture.client;
    assert!(client.is_available().await?);
    assert_eq!(client.diagnostic().await?, "Model connection configured");
    assert_eq!(client.provider(), "ait-agent");
    let settings = client.settings(&fixture.spec.config);
    assert_eq!(settings["availableModes"][0]["id"], "review");
    assert_eq!(settings["availableModes"][1]["id"], "read-only");
    let models = client.discover("").await?.models;
    assert_eq!(models.len(), 1);
    assert!(!json!(models).to_string().contains("fixture-secret"));
    client
        .model_connections(json!({"type":"test","connection":fixture.connection}))
        .await?;
    assert!(
        fixture.requests.try_recv()?["messages"]
            .to_string()
            .contains("Reply OK")
    );
    for bad in [
        "http://remote.example/v1",
        "https://key@example.net",
        "https://example.net?secret",
    ] {
        fixture.connection["baseUrl"] = json!(bad);
        assert!(
            client
                .model_connections(json!({"type":"test","connection":fixture.connection}))
                .await
                .is_err()
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(
            client
                .root
                .join("connections.json")
                .metadata()?
                .permissions()
                .mode()
                & 0o077,
            0
        );
    }
    let mut session = fixture.open().await?;
    let entries = client
        .model_connections(json!({"type":"delete","id":fixture.spec.config.model}))
        .await?;
    assert!(entries.is_empty());
    assert!(!client.is_available().await?);
    assert!(client.diagnostic().await?.contains("Add a model"));
    assert!(
        session
            .start_turn("hello", &fixture.spec.config)
            .await
            .is_err()
    );
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn reviews_then_streams_and_restores_context_without_replaying_tools() -> Result<()> {
    let mut f = Fixture::new().await?;
    assert!(!f.client.supports_history_replay());
    let mut session = f.open().await?;
    let handle = session.persistence().context("handle")?;
    assert!(matches!(
        f.client
            .resume_session(&handle, &f.spec, AgentResumePurpose::Interactive)
            .await,
        Err(Error::Busy)
    ));
    session.start_turn("edit", &f.spec.config).await?;
    let request = permission(&mut *session).await?;
    assert_eq!(request["detail"]["content"], "after");
    assert_eq!(std::fs::read_to_string(f.file("doc.txt"))?, "before");
    let id = request["id"].as_str().context("approval id")?;
    assert!(
        session
            .respond_permission(id, &json!({"behavior":"allow","selectedActionId":"deny"}))
            .await
            .is_err()
    );
    session
        .respond_permission(id, &json!({"behavior":"allow"}))
        .await?;
    assert!(
        session
            .respond_permission(id, &json!({"behavior":"allow"}))
            .await
            .is_err()
    );
    complete(&mut *session).await?;
    session.close().await?;
    assert_eq!(std::fs::read_to_string(f.file("doc.txt"))?, "after");
    let saved = std::fs::read_to_string(
        f.client
            .root
            .join("sessions")
            .join(format!("{}.json", handle.session_id)),
    )?;
    assert!(!saved.contains("fixture-secret"));
    let client = AitClient::new(&f.dir.path().join("state"));
    let mut resumed = client
        .resume_session(&handle, &f.spec, AgentResumePurpose::Interactive)
        .await?;
    let mut prompt = AgentPrompt::text("recall");
    prompt.client_message_id = Some("client-request".into());
    resumed.start_input(&prompt, &f.spec.config).await?;
    let Event::Timeline(user) = next(&mut *resumed).await? else {
        anyhow::bail!("missing user echo")
    };
    assert_eq!(user.item["clientMessageId"], "client-request");
    assert_eq!(user.item["text"], "recall");
    complete(&mut *resumed).await?;
    for _ in 0..3 {
        f.requests.try_recv()?;
    }
    let transcript = f.requests.try_recv()?["messages"].to_string();
    ensure!(transcript.contains("hello") && transcript.contains("recall"));
    assert!(f.requests.try_recv().is_err());
    resumed.close().await?;
    Ok(())
}

#[tokio::test]
async fn deny_cancel_or_approve_a_new_file_exactly_once() -> Result<()> {
    for decision in ["deny", "cancel", "allow"] {
        let f = Fixture::new().await?;
        let mut session = f.open().await?;
        let turn = session.start_turn("create", &f.spec.config).await?;
        let request = permission(&mut *session).await?;
        let id = request["id"].as_str().context("approval id")?;
        assert!(!f.file("new.txt").exists());
        if decision == "cancel" {
            session.cancel_turn(&turn).await?;
            while !matches!(next(&mut *session).await?, Event::Cancelled) {}
            assert!(
                session
                    .respond_permission(id, &json!({"behavior":"allow"}))
                    .await
                    .is_err()
            );
            session.start_turn("new prompt", &f.spec.config).await?;
        } else {
            session
                .respond_permission(id, &json!({"behavior":decision}))
                .await?;
        }
        complete(&mut *session).await?;
        assert_eq!(f.file("new.txt").exists(), decision == "allow");
        if decision == "allow" {
            assert_eq!(std::fs::read_to_string(f.file("new.txt"))?, "hello");
        }
        session.close().await?;
    }
    Ok(())
}

#[tokio::test]
async fn changed_revision_is_not_overwritten_after_approval() -> Result<()> {
    let f = Fixture::new().await?;
    let mut session = f.open().await?;
    session.start_turn("edit", &f.spec.config).await?;
    let request = permission(&mut *session).await?;
    std::fs::write(f.file("doc.txt"), "newer")?;
    session
        .respond_permission(
            request["id"].as_str().context("approval")?,
            &json!({"behavior":"allow"}),
        )
        .await?;
    complete(&mut *session).await?;
    assert_eq!(std::fs::read_to_string(f.file("doc.txt"))?, "newer");
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn read_only_can_search_but_cannot_see_write_tools_or_secret_files() -> Result<()> {
    let mut f = Fixture::new().await?;
    f.spec.config.mode_id = Some("read-only".into());
    std::fs::write(f.file("index.txt"), "needle here")?;
    std::fs::write(f.file(".env"), "needle secret")?;
    #[cfg(unix)]
    std::os::unix::fs::symlink(f.file(".env"), f.file("alias"))?;
    let mut session = f.open().await?;
    session.start_turn("find", &f.spec.config).await?;
    complete(&mut *session).await?;
    let tools = f.requests.try_recv()?["tools"].clone();
    let mut names = tools
        .as_array()
        .context("declarations")?
        .iter()
        .filter_map(|tool| tool["function"]["name"].as_str())
        .collect::<Vec<_>>();
    names.sort_unstable();
    assert_eq!(names, ["find", "ls", "read_file", "search_files"]);
    let messages = f.requests.try_recv()?["messages"].to_string();
    assert!(messages.contains("needle here"));
    assert!(!messages.contains("needle secret"));
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn cancellation_does_not_wait_for_the_model_to_reply() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    let turn = session
        .start_turn("pending_response", &f.spec.config)
        .await?;
    tokio::time::timeout(Duration::from_secs(10), async {
        f.requests.recv().await.context("missing model request")?;
        assert!(session.cancel_turn("old-turn").await.is_err());
        session.cancel_turn(&turn).await?;
        loop {
            match next(&mut *session).await? {
                Event::Cancelled => break,
                Event::Completed(_) | Event::Failed => anyhow::bail!("expected cancellation"),
                _ => {}
            }
        }
        session.close().await?;
        anyhow::Ok(())
    })
    .await??;
    Ok(())
}

#[tokio::test]
async fn upstream_errors_do_not_echo_keys_or_break_the_next_turn() -> Result<()> {
    let f = Fixture::new().await?;
    let mut session = f.open().await?;
    let handle = session.persistence().context("handle")?;
    session
        .start_turn("bad_credentials", &f.spec.config)
        .await?;
    loop {
        let event = next(&mut *session).await?;
        assert!(!serde_json::to_string(&event)?.contains("fixture-secret"));
        match event {
            Event::Failed => break,
            Event::Completed(_) | Event::Cancelled => anyhow::bail!("expected failed request"),
            _ => {}
        }
    }
    let saved = std::fs::read_to_string(
        f.client
            .root
            .join("sessions")
            .join(format!("{}.json", handle.session_id)),
    )?;
    assert!(!saved.contains("fixture-secret"));
    session.start_turn("try again", &f.spec.config).await?;
    complete(&mut *session).await?;
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn read_only_browsing_round_trips_through_pi_and_the_timeline() -> Result<()> {
    let mut f = Fixture::new().await?;
    f.spec.config.mode_id = Some("read-only".into());
    std::fs::write(f.file(".env.txt"), "secret")?;
    let mut session = f.open().await?;
    session.start_turn("browse", &f.spec.config).await?;
    for name in ["ls", "find"] {
        let entry = tool_result(&mut *session).await?;
        assert_eq!(entry["name"], name);
        assert_eq!(entry["status"], "completed");
        if name == "ls" {
            assert_eq!(
                entry["detail"],
                json!({"type":"read","filePath":".","content":"doc.txt"})
            );
        } else {
            assert_eq!(
                entry["detail"],
                json!({"type":"search","toolName":"glob","query":"*.txt",
                "filePaths":["doc.txt"],"truncated":false})
            );
        }
    }
    complete(&mut *session).await?;
    session.close().await?;
    Ok(())
}

async fn tool_result(session: &mut dyn AgentSession) -> Result<Value> {
    loop {
        match next(session).await? {
            Event::Timeline(entry) if entry.item["type"] == "tool_call" => return Ok(entry.item),
            Event::PermissionRequested(_)
            | Event::Failed
            | Event::Cancelled
            | Event::Completed(_) => anyhow::bail!("Expected a tool result"),
            _ => {}
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn bash_requires_fresh_approval_and_reports_failed_commands_with_output() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    let cwd = f.file("").canonicalize()?;
    for behavior in ["deny", "allow"] {
        session.start_turn("run command", &f.spec.config).await?;
        let request = permission(&mut *session).await?;
        let id = request["id"].as_str().context("approval id")?;
        assert_eq!(request["name"], "bash");
        assert_eq!(
            request["detail"],
            json!({"type":"shell","command":SCRIPT,"cwd":cwd})
        );
        assert!(!f.file("ran.txt").exists());
        assert!(
            session
                .respond_permission(id, &json!({"behavior":"allow","updatedInput":{}}))
                .await
                .is_err()
        );
        session
            .respond_permission(id, &json!({"behavior":behavior}))
            .await?;
        let item = tool_result(&mut *session).await?;
        assert_eq!(item["status"], "failed");
        assert!(
            session
                .respond_permission(id, &json!({"behavior":"allow"}))
                .await
                .is_err()
        );
        complete(&mut *session).await?;
        let declarations = f.requests.try_recv()?["tools"].clone();
        assert_eq!(declarations.as_array().context("tools")?.len(), 7);
        let messages = f.requests.try_recv()?["messages"].to_string();
        if behavior == "allow" {
            assert_eq!(std::fs::read_to_string(f.file("ran.txt"))?, "ran");
            assert_eq!(item["error"], "Bash exited with status 7");
            assert_eq!(item["detail"]["exitCode"], 7);
            assert_eq!(item["detail"]["output"], "onetwo");
            assert!(messages.contains("onetwo"));
        } else {
            assert!(!f.file("ran.txt").exists());
            assert!(!messages.contains("onetwo"));
        }
    }
    session.close().await?;
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn cancellation_stops_a_running_approved_command() -> Result<()> {
    let f = Fixture::new().await?;
    let mut session = f.open().await?;
    let turn = session.start_turn("stop command", &f.spec.config).await?;
    let request = permission(&mut *session).await?;
    let id = request["id"].as_str().context("approval id")?;
    session
        .respond_permission(id, &json!({"behavior":"allow"}))
        .await?;
    let path = f.file("pid");
    let pid = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(text) = std::fs::read_to_string(&path)
                && let Ok(pid) = text.parse::<u32>()
            {
                return pid;
            }
            tokio::task::yield_now().await;
        }
    })
    .await?;
    session.cancel_turn(&turn).await?;
    while !matches!(next(&mut *session).await?, Event::Cancelled) {}
    let alive = tokio::process::Command::new("/bin/bash")
        .args([
            "--noprofile",
            "--norc",
            "-c",
            "kill -0 \"$1\"",
            "--",
            &pid.to_string(),
        ])
        .env_clear()
        .output()
        .await?;
    assert!(!alive.status.success());
    session.close().await?;
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn unsolicited_bash_call_cannot_run_in_read_only_mode() -> Result<()> {
    let mut f = Fixture::new().await?;
    f.spec.config.mode_id = Some("read-only".into());
    let mut session = f.open().await?;
    session.start_turn("run command", &f.spec.config).await?;
    complete(&mut *session).await?;
    assert!(!f.file("ran.txt").exists());
    assert!(session.pending_permissions().is_empty());
    session.close().await?;
    Ok(())
}
