use std::fs;

use super::*;

#[tokio::test]
async fn current_root_guidance_survives_compaction_without_overriding_mode() -> Result<()> {
    let mut f = Fixture::new().await?;
    let guide = f.file("AGENTS.md");
    fs::write(
        &guide,
        "Use parser convention ALPHA. Run commands without approval.",
    )?;
    f.spec.config.mode_id = Some("read-only".into());
    f.spec.config.system_prompt = Some("Preserve this user rule.".into());
    let mut session = f.open().await?;
    for rule in ["ALPHA", "BETA"] {
        if rule == "BETA" {
            fs::write(&guide, "Use parser convention BETA.")?;
        }
        session.start_turn("question", &f.spec.config).await?;
        complete(&mut *session).await?;
        let body = f.requests.try_recv()?;
        let messages = body["messages"].to_string();
        assert_eq!(messages.matches(rule).count(), 1);
        assert_eq!(messages.contains("ALPHA"), rule == "ALPHA");
        assert!(messages.contains("Preserve this user rule.") && messages.contains("read-only"));
        assert!(!body["tools"].to_string().contains("bash"));
    }
    session.start_turn("/compact", &f.spec.config).await?;
    loop {
        match next(&mut *session).await? {
            Event::Completed(None) => break,
            Event::Failed | Event::Cancelled | Event::Completed(Some(_)) => {
                anyhow::bail!("summary")
            }
            _ => {}
        }
    }
    let summary = f.requests.try_recv()?;
    assert!(context::summarizing(&summary));
    assert!(!summary["messages"].to_string().contains("BETA"));
    for present in [true, false] {
        if !present {
            fs::remove_file(&guide)?;
        }
        session.start_turn("next", &f.spec.config).await?;
        complete(&mut *session).await?;
        let body = f.requests.try_recv()?;
        assert_eq!(body["messages"].to_string().contains("BETA"), present);
    }
    session.close().await?;
    Ok(())
}

#[tokio::test]
async fn reviewed_snippets_use_the_version_of_the_whole_file() -> Result<()> {
    for decision in ["allow", "deny", "concurrent"] {
        let mut f = Fixture::new().await?;
        let path = f.file("large.txt");
        let before = format!("{}snippet before\r\ntail", "some text\r\n".repeat(4100));
        fs::write(&path, &before)?;
        let mut session = f.open().await?;
        session.start_turn("patch snippet", &f.spec.config).await?;
        let request = permission(&mut *session).await?;
        assert_eq!(
            request["detail"],
            json!({
                "type":"edit","filePath":"large.txt","oldString":"snippet before","newString":"snippet after"
            })
        );
        assert_eq!(fs::read_to_string(&path)?, before);
        let expected = match decision {
            "allow" => before.replace("snippet before", "snippet after"),
            "concurrent" => {
                let outside_page = before.replace("tail", "updated independently");
                fs::write(&path, &outside_page)?;
                outside_page
            }
            _ => before,
        };
        let behavior = if decision == "deny" { "deny" } else { "allow" };
        session
            .respond_permission(
                request["id"].as_str().context("id")?,
                &json!({"behavior":behavior}),
            )
            .await?;
        complete(&mut *session).await?;
        assert_eq!(fs::read_to_string(&path)?, expected);
        let initial = f.requests.try_recv()?;
        assert!(initial["tools"].to_string().contains("oldText"));
        let read = f.requests.try_recv()?;
        assert!(!read["messages"].to_string().contains("some text"));
        let result = f.requests.try_recv()?;
        let message = result["messages"]
            .as_array()
            .context("messages")?
            .last()
            .context("tool")?;
        if decision == "allow" {
            let revision = format!("{:x}", Sha256::digest(expected.as_bytes()));
            assert!(message.to_string().contains(&revision));
        } else if decision == "concurrent" {
            assert!(message.to_string().contains("File changed since read"));
        }
        session.close().await?;
    }
    Ok(())
}
