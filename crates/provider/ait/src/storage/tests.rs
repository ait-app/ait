use std::sync::Arc;

use pi_ai::{UserContent, UserMessage};
use pi_embedded::{ToolEffect, ToolInvocation, ToolResult};
use serde_json::Value;

use super::*;

fn snapshot(id: &str) -> SessionSnapshot {
    SessionSnapshot {
        version: 1,
        id: id.to_owned(),
        revision: 0,
        sequence: 0,
        status: SessionStatus::Running,
        model: Model::default(),
        messages: Vec::new(),
        partial: None,
        steering: Vec::new(),
        follow_ups: Vec::new(),
        invocations: Vec::new(),
        usage: Vec::new(),
        context_start: 0,
        context_summary: None,
        error: None,
        needs_response: true,
    }
}

async fn advance(store: &Store, session: &mut SessionSnapshot) -> Result<()> {
    let previous = session.revision;
    session.revision += 1;
    session.sequence += 1;
    store.save(session, Some(previous)).await
}

#[tokio::test]
async fn progress_advances_memory_without_rewriting_durable_messages() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = Arc::new(State::acquire(
        root.path(),
        "project".into(),
        Uuid::new_v4(),
    )?);
    let mut session = snapshot(&state.id);
    let store = Store::new(state.clone(), "model".into(), None, &session.model).await?;
    store.save(&session, None).await?;
    for _ in 0..10 {
        advance(&store, &mut session).await?;
    }
    assert_eq!(store.load(&state.id).await?.context("memory")?.revision, 10);
    assert_eq!(state.load().await?.1.revision, 0);
    for text in ["previous", "latest"] {
        session.messages.push(Message::User(UserMessage {
            content: UserContent::Text(text.to_owned()),
            timestamp: 0,
        }));
        advance(&store, &mut session).await?;
        assert_eq!(state.load().await?.1.revision, session.revision);
    }
    session.context_start = 1;
    session.context_summary = Some("summary".into());
    advance(&store, &mut session).await?;
    assert_eq!(state.load().await?.1.context_start, 1);
    session.needs_response = false;
    session.status = SessionStatus::Idle;
    advance(&store, &mut session).await?;
    assert_eq!(state.load().await?.1, session);
    session.status = SessionStatus::Disposed;
    advance(&store, &mut session).await?;
    assert_eq!(state.load().await?.1.status, SessionStatus::Idle);
    Ok(())
}

#[tokio::test]
async fn recovery_distinguishes_approval_execution_and_saved_results_in_a_batch() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = Arc::new(State::acquire(
        root.path(),
        "project".into(),
        Uuid::new_v4(),
    )?);
    let mut session = snapshot(&state.id);
    let store = Store::new(state.clone(), "model".into(), None, &session.model).await?;
    session.invocations = ["first", "second"]
        .map(|id| ToolInvocation {
            session_id: state.id.clone(),
            id: id.into(),
            name: "bash".into(),
            args: pi_ai::JsonObject::new(),
            effect: ToolEffect::Mutation,
            phase: InvocationPhase::Pending,
            result: None,
            approved: None,
        })
        .into();
    session.status = SessionStatus::AwaitingApproval;
    session.invocations[0].phase = InvocationPhase::Approval;
    store.save(&session, None).await?;
    session.status = SessionStatus::Running;
    session.invocations[0].approved = Some(true);
    session.invocations[0].phase = InvocationPhase::Pending;
    advance(&store, &mut session).await?;
    let mut approved = state.load().await?.1;
    recover(&mut approved);
    assert!(!serde_json::to_string(&approved.messages)?.contains("Outcome unknown"));

    session.invocations[0].phase = InvocationPhase::Executing;
    advance(&store, &mut session).await?;
    let mut interrupted = state.load().await?.1;
    assert_eq!(interrupted.invocations[0].phase, InvocationPhase::Executing);
    recover(&mut interrupted);
    assert!(serde_json::to_string(&interrupted.messages[0])?.contains("Outcome unknown"));
    assert!(
        interrupted
            .invocations
            .iter()
            .all(|call| { call.phase == InvocationPhase::Completed && call.approved.is_none() })
    );
    assert!(!interrupted.needs_response);
    recover(&mut interrupted);
    assert_eq!(interrupted.messages.len(), 2);

    session.invocations[0].phase = InvocationPhase::Completed;
    session.invocations[0].result = Some(ToolResult::text("recorded", Value::Null));
    advance(&store, &mut session).await?;
    let mut finished = state.load().await?.1;
    recover(&mut finished);
    assert!(serde_json::to_string(&finished.messages[0])?.contains("recorded"));
    assert_eq!(finished.status, SessionStatus::Idle);
    Ok(())
}
