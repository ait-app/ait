use axum::http::StatusCode;
use provider_core::ports::diagnostics::Category;

use super::*;

pub(super) fn response(body: &Value, input: &str) -> Option<axum::response::Response> {
    let (status, code) = if input.contains("mock-quota") {
        (StatusCode::TOO_MANY_REQUESTS, "insufficient_quota")
    } else if input.contains("mock-throttle")
        || (input.contains("summary-throttle") && context::summarizing(body))
    {
        (StatusCode::TOO_MANY_REQUESTS, "rate_limit_exceeded")
    } else if input.contains("mock-overflow") {
        (StatusCode::BAD_REQUEST, "context_length_exceeded")
    } else {
        return None;
    };
    Some(
        (
            status,
            Json(json!({"error":{"message":"private upstream fixture-secret","code":code}})),
        )
            .into_response(),
    )
}

async fn failed(session: &mut dyn AgentSession, expected: Category) -> Result<()> {
    loop {
        let event = next(session).await?;
        assert!(!serde_json::to_string(&event)?.contains("fixture-secret"));
        match event {
            Event::Failed => break,
            Event::Completed(_) | Event::Cancelled => anyhow::bail!("expected failure"),
            _ => {}
        }
    }
    let diagnostic = session.failure_diagnostic().context("classified failure")?;
    assert_eq!(diagnostic.category, expected);
    let message = session.failure_message().context("safe message")?;
    assert!(!message.contains("fixture-secret") && !message.contains("private upstream"));
    Ok(())
}

#[tokio::test]
async fn model_failures_are_classified_and_clear_on_the_next_turn() -> Result<()> {
    for (input, category, status) in [
        ("bad_credentials", Category::Authentication, 401),
        ("mock-quota", Category::Quota, 429),
        ("mock-throttle", Category::RateLimit, 429),
        ("mock-overflow", Category::ContextLimit, 400),
    ] {
        let f = Fixture::new().await?;
        let mut session = f.open().await?;
        session.start_turn(input, &f.spec.config).await?;
        failed(&mut *session, category).await?;
        assert_eq!(
            session.failure_diagnostic().and_then(|d| d.http_status),
            Some(status)
        );
        session.start_turn("continue", &f.spec.config).await?;
        complete(&mut *session).await?;
        assert!(session.failure_diagnostic().is_none() && session.failure_message().is_none());
        session.close().await?;
    }
    Ok(())
}

#[tokio::test]
async fn local_context_limit_and_summary_failures_have_separate_diagnostics() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    assert!(
        session
            .start_turn(&"x".repeat(110_000), &f.spec.config)
            .await
            .is_err()
    );
    assert_eq!(
        session.failure_diagnostic().map(|d| d.category),
        Some(Category::ContextLimit)
    );
    assert!(
        session
            .failure_message()
            .context("context hint")?
            .contains("/compact")
    );
    assert!(f.requests.try_recv().is_err());
    for input in ["summary-throttle", "new question"] {
        session.start_turn(input, &f.spec.config).await?;
        complete(&mut *session).await?;
    }
    session.start_turn("/compact", &f.spec.config).await?;
    failed(&mut *session, Category::RateLimit).await?;
    session.close().await?;
    Ok(())
}
