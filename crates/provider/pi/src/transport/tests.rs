use super::*;

/// Simulate a cached shutdown failure after the fixture process has been reaped.
#[cfg(unix)]
pub(crate) fn fail_completed_shutdown(transport: &mut Transport) {
    assert!(transport.closed && transport.shutdown.is_none());
    transport.shutdown_result = Some(Err(AgentSessionError::Failed));
}

#[test]
fn spawn_guidance_retains_only_safe_os_facts_with_an_optional_code() {
    let error = VersionError::Spawn {
        kind: std::io::ErrorKind::PermissionDenied,
        os_error: Some(13),
    };
    assert_eq!(
        error.to_string(),
        "Pi executable could not be started (error kind: PermissionDenied, OS error: 13); check its interpreter, executable format, and execution permissions."
    );
    let error = VersionError::Spawn {
        kind: std::io::ErrorKind::PermissionDenied,
        os_error: None,
    };
    assert_eq!(
        error.to_string(),
        "Pi executable could not be started (error kind: PermissionDenied); check its interpreter, executable format, and execution permissions."
    );
}

#[cfg(unix)]
#[tokio::test]
async fn exhausted_host_resources_leave_the_installation_unknown_instead_of_unavailable() {
    use std::os::unix::fs::PermissionsExt;

    use provider_core::ports::agent_session::AgentClient;

    assert!(matches!(
        VersionError::launch(&std::io::Error::from(std::io::ErrorKind::OutOfMemory)),
        VersionError::Resources
    ));
    assert!(matches!(
        VersionError::launch(&std::io::Error::from(std::io::ErrorKind::NotFound)),
        VersionError::Spawn {
            kind: std::io::ErrorKind::NotFound,
            os_error: None
        }
    ));
    let directory = tempfile::tempdir().unwrap();
    let client = PiClient::new(directory.path().join("pi"));
    std::fs::write(&client.program, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&client.program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let failure = &client.version.failure;

    *failure.lock().await = Some((VersionError::Resources, tokio::time::Instant::now()));
    assert_eq!(client.is_available().await, Err(AgentSessionError::Failed));
    assert_eq!(version(&client).await, Err(AgentSessionError::Failed));
    assert!(
        client
            .diagnostic()
            .await
            .unwrap()
            .contains("ran out of processes, open files or memory")
    );

    let denied = VersionError::Spawn {
        kind: std::io::ErrorKind::PermissionDenied,
        os_error: Some(13),
    };
    *failure.lock().await = Some((denied, tokio::time::Instant::now()));
    assert_eq!(client.is_available().await, Ok(false));
    assert_eq!(version(&client).await, Err(AgentSessionError::Unavailable));
}

#[tokio::test]
async fn writes_distinguish_closed_input_from_timeout_and_frame_limit() {
    let input = Mutex::new(None);
    assert_eq!(
        write(&input, &json!({}), Duration::from_secs(1)).await,
        Err(Category::Closed)
    );
    let _guard = input.lock().await;
    assert_eq!(
        write(&input, &json!({}), Duration::from_millis(1)).await,
        Err(Category::Timeout)
    );
    assert_eq!(
        write(
            &input,
            &json!("x".repeat(MAX_FRAME)),
            Duration::from_secs(1)
        )
        .await,
        Err(Category::Protocol)
    );
}

#[tokio::test]
async fn extension_notifications_need_no_reply_but_unknown_methods_fail_explicitly() {
    let input = Mutex::new(None);
    for method in [
        "notify",
        "setStatus",
        "setWidget",
        "setTitle",
        "set_editor_text",
    ] {
        assert_eq!(
            extension_response(
                &input,
                &json!({"method":method,"id":"notice"}),
                Duration::from_secs(1)
            )
            .await,
            Ok(())
        );
    }
    for message in [
        json!({"method":"future_dialog","id":"request"}),
        json!({"method":"future_dialog"}),
        json!({}),
    ] {
        assert_eq!(
            extension_response(&input, &message, Duration::from_secs(1))
                .await
                .unwrap_err()
                .source,
            "extension_method"
        );
    }
    for method in ["select", "confirm", "input", "editor"] {
        assert_eq!(
            extension_response(&input, &json!({"method":method}), Duration::from_secs(1))
                .await
                .unwrap_err()
                .source,
            "extension_id"
        );
    }
}

#[test]
fn numeric_short_versions_are_actionable_and_probes_remain_bounded() {
    for text in ["1", "1.2", "1.2.3.4"] {
        let version = parse_version(text.as_bytes()).unwrap();
        assert_eq!(version.text, text);
        assert!(!version.supported);
    }
    assert!(parse_version(&[b'1'; MAX_VERSION_BYTES + 1]).is_err());
    assert!(parse_version(b"invalid").is_err());
}

#[cfg(unix)]
mod shutdown;

#[test]
fn notice_classification_requires_both_native_type_and_method() {
    for (value, expected) in [
        (
            json!({"type":"extension_ui_request", "method":"notify"}),
            true,
        ),
        (
            json!({"type":"extension_ui_request", "method":"input"}),
            false,
        ),
        (json!({"type":"other", "method":"notify"}), false),
        (json!({"method":"notify"}), false),
        (json!({"type":"extension_ui_request"}), false),
    ] {
        assert_eq!(Record { value, bytes: 0 }.is_notice(), expected);
    }
}
