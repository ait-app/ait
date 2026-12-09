use super::*;

#[tokio::test]
async fn acp_file_tools_project_typed_changes_from_diff_blocks_and_locations() {
    let (_root, client, spec) = fixture();
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("edit", &spec.config).await.unwrap();
    let events = finish(session.as_mut()).await;
    let rows: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }
                if entry.item["type"] == "tool_call" =>
            {
                Some((
                    entry.item["callId"].as_str().unwrap().to_owned(),
                    entry.item["status"].as_str().unwrap().to_owned(),
                    entry.item["detail"].clone(),
                ))
            }
            _ => None,
        })
        .collect();
    let detail = |id: &str, status: &str| {
        rows.iter()
            .find(|row| row.0 == id && row.1 == status)
            .unwrap_or_else(|| panic!("{id} {status} in {rows:?}"))
            .2
            .clone()
    };
    // A pending edit already names its file from the location.
    assert_eq!(
        detail("edit-1", "running"),
        json!({"type":"edit","filePath":"/work/src/lib.rs"})
    );
    // The diff block is read although rawOutput is present, and kind persists across updates.
    assert_eq!(
        detail("edit-1", "completed"),
        json!({"type":"edit","filePath":"/work/src/lib.rs",
            "oldString":"keep\nold\n","newString":"keep\nnew1\nnew2\n"})
    );
    assert_eq!(
        detail("write-1", "running"),
        json!({"type":"edit","filePath":"/work/new.txt"})
    );
    assert_eq!(
        detail("write-1", "completed"),
        json!({"type":"write","filePath":"/work/new.txt","content":"x\ny\n"})
    );
    assert_eq!(
        detail("multi-1", "completed"),
        json!({"type":"edit","filePath":"/work/a.rs","oldString":"1","newString":"2"})
    );
    assert_eq!(
        detail("multi-1:file:1", "completed"),
        json!({"type":"write","filePath":"/work/b.rs","content":"new"})
    );
    assert_eq!(
        detail("delete-1", "completed"),
        json!({"type":"edit","filePath":"/work/gone.txt"})
    );
    assert_eq!(detail("shell-1", "completed")["type"], "unknown");
    session.close().await.unwrap();
}
