use super::*;

/// Written by the fixture only when it ends because its stdin closed, not when it is killed.
const EXITED: &str = "exited-by-itself";

/// The fixture, asked to record that it ended by itself.
fn recording_fixture() -> (tempfile::TempDir, ClaudeClient, AgentSessionSpec) {
    let (root, client, spec) = fixture();
    std::fs::write(root.path().join("record-exit"), "").unwrap();
    (root, client, spec)
}

#[tokio::test]
async fn a_probe_lets_claude_exit_by_itself() {
    let (root, client, spec) = recording_fixture();
    client.probe(&spec).await.unwrap();
    assert!(root.path().join(EXITED).exists());
}

#[tokio::test]
async fn an_mcp_listing_lets_claude_exit_by_itself() {
    let (root, client, spec) = recording_fixture();
    client.mcp_servers(&spec).await.unwrap();
    assert!(root.path().join(EXITED).exists());
}

#[tokio::test]
async fn a_summary_lets_claude_exit_by_itself() {
    let (root, client, spec) = recording_fixture();
    std::fs::write(root.path().join("metadata-response.json"), "{}").unwrap();
    client
        .generate_summary(&spec, "source", &serde_json::json!({}))
        .await
        .unwrap();
    assert!(root.path().join(EXITED).exists());
}

#[tokio::test]
async fn a_probed_claude_that_ignores_closed_stdin_is_killed() {
    let (root, client, spec) = recording_fixture();
    std::fs::write(root.path().join("ignore-stdin-close"), "").unwrap();
    client.probe(&spec).await.unwrap();
    assert!(!root.path().join(EXITED).exists());
    let pid = std::fs::read_to_string(root.path().join("claude-pid")).unwrap();
    // The probe reaped it, so the process table no longer holds it.
    assert!(
        !std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    );
}
