use std::fs;

use super::*;

#[tokio::test]
async fn only_explicit_yolo_grants_unattended_access() -> Result<()> {
    let mut f = Fixture::new().await?;
    let catalog = f.client.discover("").await?.modes;
    assert_eq!(
        f.client.settings(&f.spec.config)["availableModes"],
        json!(catalog)
    );
    let ids = ["review", "plan", "acceptEdits", "yolo"];
    assert_eq!(catalog.len(), ids.len());
    for (mode, id) in catalog.iter().zip(ids) {
        assert_eq!(mode["id"], id);
        assert_eq!(mode["isUnattended"], id == "yolo");
        assert_eq!(mode["colorTier"] == "dangerous", id == "yolo");
        assert_eq!(mode["isDefault"], id == "review");
        f.spec.config.mode_id = Some(id.into());
        f.client.validate_selection(&f.spec).await?;
        let policy = Mode::parse(Some(id))?;
        assert_eq!(policy.auto_approves("bash"), id == "yolo");
        assert!(!policy.auto_approves("unknown_tool"));
    }
    f.spec.config.mode_id = Some("auto".into());
    assert_eq!(
        f.client.validate_selection(&f.spec).await,
        Err(Error::Rejected)
    );
    Ok(())
}

#[tokio::test]
async fn plan_asks_for_steps_and_rejects_unsolicited_writes() -> Result<()> {
    let mut f = Fixture::new().await?;
    f.spec.config.mode_id = Some("plan".into());
    let mut session = f.open().await?;
    session.start_turn("create", &f.spec.config).await?;
    complete(&mut *session).await?;
    let request = f.requests.try_recv()?;
    let instructions = request["messages"].to_string();
    assert!(instructions.contains("Answer questions"));
    assert!(instructions.contains("implementation plan"));
    let tools = request["tools"].as_array().context("tools")?;
    assert_eq!(tools.len(), 4);
    for name in ["ls", "find", "read_file", "search_files"] {
        assert!(tools.iter().any(|t| t["function"]["name"] == name));
    }
    assert!(!f.file("new.txt").exists());
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn automatic_edits_are_limited_to_the_selected_turn() -> Result<()> {
    for mode in ["acceptEdits", "yolo"] {
        let mut f = Fixture::new().await?;
        let mut session = f.open().await?;
        f.spec.config.mode_id = Some(mode.into());
        fs::write(f.file("doc.txt"), "before")?;
        for input in ["create", "edit"] {
            session.start_turn(input, &f.spec.config).await?;
            complete(&mut *session).await?;
            assert!(session.pending_permissions().is_empty());
        }
        assert_eq!(fs::read_to_string(f.file("new.txt"))?, "hello");
        assert_eq!(fs::read_to_string(f.file("doc.txt"))?, "after");
        assert_eq!(session.runtime_info().await?.mode_id.as_deref(), Some(mode));
        fs::remove_file(f.file("new.txt"))?;
        f.spec.config.mode_id = None;
        session.start_turn("create", &f.spec.config).await?;
        let request = permission(&mut *session).await?;
        assert_eq!(request["name"], "write_file");
        assert!(!f.file("new.txt").exists());
        session.close().await?;
    }
    Ok(())
}

#[cfg(unix)]
#[tokio::test]
async fn yolo_executes_bash_but_accept_edits_still_asks_for_a_simple_command() -> Result<()> {
    let mut f = Fixture::new().await?;
    let mut session = f.open().await?;
    f.spec.config.mode_id = Some("yolo".into());
    session.start_turn("run command", &f.spec.config).await?;
    complete(&mut *session).await?;
    assert_eq!(fs::read_to_string(f.file("ran.txt"))?, "ran");
    assert!(session.pending_permissions().is_empty());
    fs::remove_file(f.file("ran.txt"))?;

    f.spec.config.mode_id = Some("acceptEdits".into());
    session.start_turn("list directory", &f.spec.config).await?;
    let request = permission(&mut *session).await?;
    assert_eq!(request["name"], "bash");
    session
        .respond_permission(
            request["id"].as_str().context("approval")?,
            &json!({"behavior":"deny"}),
        )
        .await?;
    complete(&mut *session).await?;
    assert!(!f.file("ran.txt").exists());
    session.close().await?;
    Ok(())
}
