use super::*;

#[tokio::test]
async fn effort_applies_to_every_tool_round_and_changes_on_the_next_input() -> Result<()> {
    let mut f = Fixture::with_model("gpt-5.4").await?;
    let catalog = f.client.discover("").await?.models;
    assert_eq!(catalog[0]["defaultThinkingOptionId"], "default");
    assert!(!json!(catalog).to_string().contains("fixture-secret"));
    f.spec.config.thinking_option_id = Some("high".into());
    let mut session = f.open().await?;
    let handle = session.persistence().context("handle")?;
    assert_eq!(
        session.runtime_info().await?.thinking_option_id.as_deref(),
        Some("high")
    );
    session.start_turn("browse", &f.spec.config).await?;
    f.spec.config.thinking_option_id = Some("low".into());
    complete(&mut *session).await?;
    for _ in 0..3 {
        let request = f.requests.try_recv()?;
        assert_eq!(request["reasoning_effort"], "high");
        assert!(request.get("thinking").is_none());
    }
    session.start_turn("continue", &f.spec.config).await?;
    complete(&mut *session).await?;
    assert_eq!(f.requests.try_recv()?["reasoning_effort"], "low");
    assert_eq!(
        session.runtime_info().await?.thinking_option_id.as_deref(),
        Some("low")
    );
    session.close().await?;
    let mut resumed = f
        .client
        .resume_session(&handle, &f.spec, AgentResumePurpose::Interactive)
        .await?;
    assert_eq!(
        resumed.runtime_info().await?.thinking_option_id.as_deref(),
        Some("low")
    );
    for (setting, expected) in [
        (Some("low"), Some("low")),
        (Some("xhigh"), Some("xhigh")),
        (Some("off"), Some("none")),
        (Some("default"), None),
        (None, None),
    ] {
        f.spec.config.thinking_option_id = setting.map(str::to_owned);
        resumed.start_turn("continue", &f.spec.config).await?;
        complete(&mut *resumed).await?;
        let request = f.requests.try_recv()?;
        assert_eq!(
            request.get("reasoning_effort").and_then(Value::as_str),
            expected
        );
    }
    resumed.close().await?;
    Ok(())
}

#[tokio::test]
async fn summary_requests_do_not_inherit_foreground_effort_or_force_off() -> Result<()> {
    let mut f = Fixture::with_model("gpt-5.4").await?;
    f.spec.config.thinking_option_id = Some("high".into());
    let mut session = f.open().await?;
    for input in ["first", "second"] {
        session.start_turn(input, &f.spec.config).await?;
        complete(&mut *session).await?;
        assert_eq!(f.requests.try_recv()?["reasoning_effort"], "high");
    }
    session.start_turn("/compact", &f.spec.config).await?;
    loop {
        match next(&mut *session).await? {
            Event::Completed(None) => break,
            Event::Failed | Event::Cancelled | Event::Completed(Some(_)) => {
                anyhow::bail!("summary failed")
            }
            _ => {}
        }
    }
    let summary = f.requests.try_recv()?;
    assert!(context::summarizing(&summary));
    assert!(summary.get("reasoning_effort").is_none());
    assert!(summary.get("thinking").is_none());
    session.start_turn("continue", &f.spec.config).await?;
    complete(&mut *session).await?;
    assert_eq!(f.requests.try_recv()?["reasoning_effort"], "high");
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn unsupported_efforts_never_reach_the_endpoint_or_change_the_session() -> Result<()> {
    for (name, bad) in [
        ("fixture", "high"),
        ("gpt-4o", "low"),
        ("gpt-5", "max"),
        ("o3-mini", "off"),
    ] {
        let mut f = Fixture::with_model(name).await?;
        let mut session = f.open().await?;
        let mut invalid = f.spec.clone();
        invalid.config.thinking_option_id = Some(bad.into());
        assert_eq!(
            f.client.validate_selection(&invalid).await,
            Err(Error::Rejected)
        );
        assert_eq!(
            session.start_turn("reject", &invalid.config).await,
            Err(Error::Rejected)
        );
        assert!(session.runtime_info().await?.thinking_option_id.is_none());
        assert!(f.requests.try_recv().is_err());
        session.start_turn("continue", &f.spec.config).await?;
        complete(&mut *session).await?;
        let request = f.requests.try_recv()?;
        assert!(request.get("reasoning_effort").is_none());
        assert!(request.get("thinking").is_none());
        session.close().await?;
    }
    Ok(())
}
