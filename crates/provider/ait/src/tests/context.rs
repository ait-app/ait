use provider_core::protocol::usage::AgentUsage;

use super::*;

pub(super) fn summarizing(request: &Value) -> bool {
    request["messages"][0]["content"]
        .to_string()
        .contains("Summarize the prior conversation")
}

pub(super) fn measured_reply(text: &str, prompt: u64) -> String {
    let usage = json!({"choices":[], "usage":{"prompt_tokens":prompt,"completion_tokens":16,
        "prompt_tokens_details":{"cached_tokens":50}}});
    frame(&json!({"role":"assistant","content":text}), &Value::Null)
        + &frame(&json!({}), &json!("stop"))
        + &format!("data: {usage}\n\n")
}

pub(super) fn summary_reply(input: &str) -> String {
    if input.contains("empty-summary") {
        return measured_reply("    ", 4000);
    }
    if input.contains("truncated-summary") {
        return frame(
            &json!({"role":"assistant","content":"partial"}),
            &json!("length"),
        );
    }
    if input.contains("unsafe-summary") {
        return call("write_file", &json!({"path":"bad.txt","text":"wrong"}));
    }
    measured_reply("Continue work on the parser.", 4000)
}

async fn exchange(session: &mut dyn AgentSession, f: &mut Fixture, text: &str) -> Result<Value> {
    session.start_turn(text, &f.spec.config).await?;
    complete(session).await?;
    Ok(f.requests.try_recv()?)
}

#[derive(Default)]
struct Observed {
    markers: Vec<Value>,
    ledger: Vec<u64>,
    usage: Vec<AgentUsage>,
    assistant: Vec<Value>,
}

impl Observed {
    async fn collect(session: &mut dyn AgentSession, expected: Event) -> Result<Self> {
        let mut seen = Observed::default();
        loop {
            let event = next(session).await?;
            assert!(
                !json!(event)
                    .to_string()
                    .contains("Continue work on the parser.")
            );
            match event {
                Event::Timeline(entry) if entry.item["type"] == "compaction" => {
                    seen.markers.push(entry.item);
                }
                Event::Timeline(entry) if entry.item["type"] == "assistant_message" => {
                    seen.assistant.push(entry.item["text"].clone());
                }
                Event::Usage(usage) => seen.usage.push(usage),
                Event::RequestUsage(usage) => seen
                    .ledger
                    .push(usage.input_tokens + usage.cache_read_tokens),
                Event::PermissionRequested(_) => anyhow::bail!("summary attempted a tool"),
                Event::Completed(_) | Event::Failed | Event::Cancelled => {
                    assert_eq!(event, expected);
                    return Ok(seen);
                }
                _ => {}
            }
        }
    }

    fn check_markers(&self, trigger: &str, status: &str) {
        assert_eq!(self.markers.len(), 2);
        let first = &self.markers[0];
        let last = &self.markers[1];
        assert_eq!(first["trigger"], trigger);
        assert_eq!(last["trigger"], trigger);
        assert_eq!(first["status"], "loading");
        assert_eq!(last["status"], status);
        assert!(first["compactionId"].is_string());
        assert_eq!(first["compactionId"], last["compactionId"]);
    }
}

#[tokio::test]
async fn automatic_compaction_uses_reported_occupancy_and_keeps_billing_separate() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    session.start_turn("near-window", &f.spec.config).await?;
    let seen = Observed::collect(&mut *session, Event::Completed(Some("hello".into()))).await?;
    assert_eq!(seen.usage[0].context_window_max_tokens, Some(32_768));
    assert_eq!(seen.usage[0].context_window_used_tokens, Some(25_016));
    assert_eq!(seen.usage[0].cached_input_tokens, Some(50));
    assert!(seen.markers.is_empty());
    assert!(!summarizing(&f.requests.try_recv()?));

    session.start_turn("post-window", &f.spec.config).await?;
    let seen = Observed::collect(&mut *session, Event::Completed(Some("hello".into()))).await?;
    seen.check_markers("auto", "completed");
    assert_eq!(seen.ledger, [4000, 750]);
    assert_eq!(seen.assistant, ["hello"]);
    assert_eq!(seen.usage.len(), 1);
    assert_eq!(seen.usage[0].context_window_used_tokens, Some(766));
    let summary = f.requests.try_recv()?;
    assert!(summarizing(&summary));
    assert!(summary.get("tools").is_none());
    assert_eq!(summary["max_completion_tokens"], 2048);
    let earlier = summary["messages"].to_string();
    assert!(earlier.contains("near-window"));
    assert!(!earlier.contains("post-window"));
    let request = f.requests.try_recv()?;
    assert!(request["tools"].to_string().contains("read_file"));
    let current = request["messages"].to_string();
    assert!(!current.contains("near-window"));
    assert!(current.contains("Continue work on the parser."));
    assert!(current.contains("post-window"));
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn manual_compaction_preserves_the_latest_exchange_and_resumes_without_replay() -> Result<()>
{
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    let handle = session.persistence().context("session handle")?;
    assert_eq!(f.client.commands(&f.spec).await?[0]["name"], "compact");
    assert!(
        session
            .start_turn("/compact", &f.spec.config)
            .await
            .is_err()
    );
    exchange(&mut *session, &mut f, "first question").await?;
    assert!(
        session
            .start_turn("/compact", &f.spec.config)
            .await
            .is_err()
    );
    exchange(&mut *session, &mut f, "most recent").await?;
    session.start_turn("/compact", &f.spec.config).await?;
    let seen = Observed::collect(&mut *session, Event::Completed(None)).await?;
    seen.check_markers("manual", "completed");
    assert_eq!(seen.ledger, [4000]);
    assert!(seen.assistant.is_empty());
    assert_eq!(seen.usage.len(), 1);
    assert!(
        seen.usage[0]
            .context_window_used_tokens
            .is_some_and(|t| t > 0 && t < 4000)
    );
    assert_eq!(seen.usage[0].input_tokens, None);
    let summary = f.requests.try_recv()?;
    assert!(summarizing(&summary));
    assert!(summary["messages"].to_string().contains("first question"));
    assert!(!summary["messages"].to_string().contains("most recent"));
    assert!(f.requests.try_recv().is_err());
    session.close().await?;

    let saved: Value = serde_json::from_slice(&std::fs::read(
        f.client
            .root
            .join("sessions")
            .join(format!("{}.json", handle.session_id)),
    )?)?;
    let snapshot = &saved["snapshot"];
    let start = usize::try_from(snapshot["contextStart"].as_u64().context("cut")?)?;
    assert_eq!(snapshot["messages"][start]["content"], "most recent");
    assert!(snapshot["messages"].to_string().contains("first question"));
    assert!(!snapshot["messages"].to_string().contains("/compact"));
    let client = AitClient::new(&f.dir.path().join("state"));
    f.spec.config.system_prompt = Some("Use concise answers.".into());
    f.spec.config.mode_id = Some("read-only".into());
    let mut resumed = client
        .resume_session(&handle, &f.spec, AgentResumePurpose::Interactive)
        .await?;
    let next = exchange(&mut *resumed, &mut f, "next question").await?;
    let live = next["messages"].to_string();
    assert!(live.contains("Continue work on the parser.") && live.contains("most recent"));
    assert!(live.contains("Use concise answers.") && live.contains("next question"));
    assert!(!live.contains("first question") && !live.contains("/compact"));
    assert_eq!(next["tools"].as_array().context("tools")?.len(), 4);
    resumed.start_turn("/compact", &f.spec.config).await?;
    Observed::collect(&mut *resumed, Event::Completed(None)).await?;
    let second = f.requests.try_recv()?["messages"].to_string();
    assert!(second.contains("Previous summary: Continue work on the parser."));
    assert!(second.contains("most recent"));
    assert!(!second.contains("Use concise answers.") && !second.contains("first question"));
    resumed.close().await?;
    Ok(())
}

#[tokio::test]
async fn automatic_threshold_works_without_usage_and_skips_a_system_only_prefix() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    let large = "开发".repeat(12_500);
    let request = exchange(&mut *session, &mut f, &large).await?;
    assert!(!summarizing(&request));
    assert!(request["messages"].to_string().contains(&large));
    session.start_turn("go on", &f.spec.config).await?;
    let seen = Observed::collect(&mut *session, Event::Completed(Some("hello".into()))).await?;
    seen.check_markers("auto", "completed");
    assert_eq!(seen.ledger, [4000]);
    assert!(
        seen.usage[0]
            .context_window_used_tokens
            .is_some_and(|used| used > 0 && used < 32_768 / 8)
    );
    assert!(summarizing(&f.requests.try_recv()?));
    assert!(
        f.requests.try_recv()?["messages"]
            .to_string()
            .contains("go on")
    );
    assert!(
        session
            .start_turn(&"x".repeat(110_000), &f.spec.config)
            .await
            .is_err()
    );
    assert!(f.requests.try_recv().is_err());
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn invalid_and_cancelled_summaries_leave_history_and_tools_untouched() -> Result<()> {
    for condition in [
        "empty-summary",
        "unsafe-summary",
        "truncated-summary",
        "hold-summary",
    ] {
        let mut f = Fixture::new().await?;
        let mut session = f.open().await?;
        exchange(&mut *session, &mut f, condition).await?;
        exchange(&mut *session, &mut f, "latest prompt").await?;
        let id = session.start_turn("/compact", &f.spec.config).await?;
        let request = tokio::time::timeout(Duration::from_secs(10), f.requests.recv())
            .await?
            .context("summary request")?;
        assert!(summarizing(&request));
        let expected = if condition == "hold-summary" {
            session.cancel_turn(&id).await?;
            Event::Cancelled
        } else {
            Event::Failed
        };
        let seen = Observed::collect(&mut *session, expected).await?;
        seen.check_markers("manual", "failed");
        assert!(seen.assistant.is_empty());
        let next = exchange(&mut *session, &mut f, "go on").await?;
        let live = next["messages"].to_string();
        assert!(live.contains(condition) && live.contains("latest prompt"));
        assert!(!live.contains("/compact"));
        assert!(!f.file("bad.txt").exists());
        session.close().await?;
    }
    Ok(())
}
