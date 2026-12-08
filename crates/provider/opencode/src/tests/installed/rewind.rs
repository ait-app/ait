//! Native fork before a user message through the installed CLI, resumed as an ordinary session.
use super::*;

fn user_texts(entries: &[provider_core::protocol::timeline::NativeItem]) -> Vec<&str> {
    entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .filter_map(|entry| entry.item["text"].as_str())
        .collect()
}

#[tokio::test]
#[ignore = "requires OpenCode 2.2.0+; native session fork before a message and its resumption"]
async fn installed_rewind_forks_before_a_user_message_and_resumes_the_fork() {
    let fixture = installed(false).await;
    rewind_and_resume(&fixture.client, &fixture.spec).await;
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tokio::test]
#[ignore = "requires OpenCode 2.2.0+; native fork and resumption under Workspace write confinement"]
async fn installed_rewind_forks_and_resumes_under_workspace_write_confinement() {
    // Outside the sandbox's temporary roots: native state is writable only through the
    // OpenCode state policy, and the project only as the sandboxed worktree.
    let build = std::env::current_exe()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let mut fixture = installed_at(tempfile::tempdir_in(build).unwrap(), Some("work"), false).await;
    let state = fixture.root.path().canonicalize().unwrap();
    let database = state.join("data/opencode/opencode.db");
    // The default native location, inside `XDG_DATA_HOME/opencode`.
    fixture.client.environment.insert(
        "OPENCODE_DB".into(),
        database.to_string_lossy().into_owned(),
    );
    let worktree = std::path::Path::new(&fixture.spec.cwd).to_owned();
    std::fs::create_dir_all(worktree.join(".git")).unwrap();
    fixture.spec.confinement = confinement(&worktree);
    fixture.spec.workspace_id = Some("wks_00000000000000a1".into());

    rewind_and_resume(&fixture.client, &fixture.spec).await;

    assert!(database.exists());
    assert!(!state.join("opencode.db").exists());
}

/// Two turns, a rewind before the second user message, then one turn on the fork.
async fn rewind_and_resume(client: &OpenCodeClient, spec: &AgentSessionSpec) {
    let mut session = client.create_session(spec).await.unwrap();
    for text in ["first prompt", "second prompt"] {
        session.start_turn(text, &spec.config).await.unwrap();
        completed(session.as_mut()).await;
    }
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let source = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    let target = source
        .entries
        .iter()
        .find(|entry| entry.item["text"] == "second prompt")
        .unwrap()
        .item["messageId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsRewindConversation"],
        true
    );

    let history = client.rewind(&handle, spec, &target).await.unwrap();

    assert_ne!(history.descriptor.provider_handle_id, handle.session_id);
    assert_eq!(history.descriptor.cwd, spec.cwd);
    assert!(history.parent_id.is_none());
    assert_eq!(user_texts(&history.entries), ["first prompt"]);
    assert!(client.subagents(&spec.cwd).await.unwrap().is_empty());
    let unchanged = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(unchanged.entries.len(), source.entries.len());
    let fork = domain::agent_runtime::AgentPersistenceHandle {
        provider: spec.provider.clone(),
        session_id: history.descriptor.provider_handle_id.clone(),
        native_handle: None,
        metadata: Some(history.resume_metadata.clone()),
    };
    let mut resumed = client
        .resume_session(&fork, spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    resumed
        .start_turn("after rewind", &spec.config)
        .await
        .unwrap();
    completed(resumed.as_mut()).await;
    resumed.close().await.unwrap();
    let continued = client.inspect_session(&fork, &spec.cwd).await.unwrap();
    assert_eq!(
        user_texts(&continued.entries),
        ["first prompt", "after rewind"]
    );
}
