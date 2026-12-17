use super::*;

#[test]
fn only_host_generated_ids_are_optional_for_text_only_adapters() {
    let mut prompt = AgentPrompt::text("hello");
    prompt.author = Some(Box::new(model::share::MessageAuthor::Owner));
    let mut explicit = prompt.clone();
    explicit.client_message_id = Some("client-id".into());
    explicit.ensure_receipt_id(|| panic!("must preserve the client ID"));
    assert!(!explicit.is_plain_text());
    assert!(json!(explicit).get("hostGeneratedId").is_none());
    prompt.ensure_receipt_id(|| "receipt".into());
    let mut prompt: AgentPrompt = serde_json::from_value(json!(prompt)).unwrap();
    assert_eq!(prompt.client_message_id.as_deref(), Some("receipt"));
    assert!(prompt.is_plain_text());
    prompt.output_schema = Some(json!({"type":"object"}));
    assert!(!prompt.is_plain_text());
}

#[test]
fn rich_blocks_keep_chat_history_before_user_text_and_map_native_images() {
    let prompt: AgentPrompt = serde_json::from_value(
        json!({"text":"Inspect","images":[{"data":"aGVsbG8=","mimeType":"image/png"}],
        "attachments":[{"type":"text","mimeType":"text/plain","text":"after"},
            {"type":"text","mimeType":"text/plain","contextKind":"chat_history","text":"prior"}]}),
    )
    .unwrap();
    let blocks = prompt.codex_input().unwrap();
    assert_eq!(blocks[0]["text"], "prior");
    assert_eq!(blocks[1]["text"], "Inspect");
    assert_eq!(blocks[2]["url"], "data:image/png;base64,aGVsbG8=");
    assert_eq!(blocks[3]["text"], "after");
    let blocks = prompt.claude_content().unwrap();
    assert_eq!(
        blocks[2],
        json!({"type":"image","source":{"type":"base64","media_type":"image/png","data":"aGVsbG8="}})
    );
    assert!(!prompt.is_plain_text());
    let text = AgentPrompt::text("hello");
    assert!(text.is_plain_text());
    assert_eq!(text.claude_content().unwrap(), "hello");
}

#[test]
fn attachments_preserve_forge_review_and_uploaded_file_context_without_reading_paths() {
    let prompt: AgentPrompt = serde_json::from_value(json!({"attachments":[
        {"type":"forge_change_request","number":12,"title":"Fix","url":"https://example.com/12","body":"Review this","projectPath":"group/repo","baseRefName":"main","headRefName":"fix"},
        {"type":"uploaded_file","id":"file-1","fileName":"file.txt","path":"/does-not-exist/file.txt","size":3,"mimeType":"text/plain"},
        {"type":"review","mimeType":"application/paseo-review","cwd":"/project","mode":"base","baseRef":"main","comments":[{
            "filePath":"a.rs","side":"new","lineNumber":2,"body":"Check this","context":{"hunkHeader":"@@ -1 +1 @@",
            "targetLine":{"oldLineNumber":null,"newLineNumber":2,"type":"add","content":"new"},
            "lines":[{"oldLineNumber":null,"newLineNumber":2,"type":"add","content":"new"}]}}]}]})).unwrap();
    let blocks = prompt.blocks().unwrap();
    assert!(
        blocks[0]["text"]
            .as_str()
            .unwrap()
            .contains("group/repo\nBase: main\nHead: fix\n\nReview this")
    );
    assert!(
        blocks[1]["text"]
            .as_str()
            .unwrap()
            .contains("/does-not-exist/file.txt")
    );
    assert!(blocks[2]["text"].as_str().unwrap().contains(">  -  2 +new"));
}

#[test]
fn review_attachments_name_every_comparison_and_reject_unknown_ones() {
    let review = |mode: &str| -> AgentPrompt {
        serde_json::from_value(json!({"attachments":[
            {"type":"review","mimeType":"application/paseo-review","cwd":"/project","mode":mode,"comments":[]}
        ]}))
        .unwrap()
    };
    for mode in ["all", "base", "uncommitted"] {
        assert!(
            review(mode).blocks().unwrap()[0]["text"]
                .as_str()
                .unwrap()
                .starts_with(&format!("Review attachment ({mode})")),
            "{mode}"
        );
    }
    assert_eq!(
        review("staged").validate(),
        Err(AgentSessionError::Rejected)
    );
}

#[test]
fn malformed_inputs_are_rejected_atomically_before_admission() {
    for value in [
        json!({}),
        json!({"text":" "}),
        json!({"text":"x","clientMessageId":""}),
        json!({"text":"x","outputSchema":true}),
        json!({"images":[{"data":"!bad","mimeType":"image/png"}]}),
        json!({"images":[{"data":"aA==","mimeType":"image/svg+xml"}]}),
        json!({"attachments":[{"type":"unknown"}]}),
        json!({"attachments":[{"type":"text","mimeType":"text/plain","text":"x".repeat(193*1024)}]}),
    ] {
        let prompt: AgentPrompt = serde_json::from_value(value).unwrap();
        assert_eq!(prompt.validate(), Err(AgentSessionError::Rejected));
    }
    let prompt: AgentPrompt =
        serde_json::from_value(json!({"images":[{"data":"aA==","mimeType":"image/png"}]})).unwrap();
    assert!(prompt.validate().is_ok());
}

#[test]
fn accepts_fifty_original_images_above_the_legacy_message_limit() {
    let image = PromptImage {
        data: base64::engine::general_purpose::STANDARD.encode(vec![7; 32 * 1024]),
        mime_type: "image/png".to_owned(),
    };
    let mut prompt = AgentPrompt {
        images: vec![image; 50],
        ..AgentPrompt::default()
    };
    assert!(prompt.validate().is_ok());
    assert_eq!(prompt.images[0].decode().unwrap(), vec![7; 32 * 1024]);
    prompt.images.push(prompt.images[0].clone());
    assert_eq!(prompt.validate(), Err(AgentSessionError::Rejected));
}

#[test]
fn text_beyond_sixty_four_kib_is_accepted_up_to_the_prompt_text_limit() {
    let fits = AgentPrompt::text(&"x".repeat(PROMPT_TEXT_BYTES));
    let over = AgentPrompt::text(&"x".repeat(PROMPT_TEXT_BYTES + 1));
    let with_attachment: AgentPrompt = serde_json::from_value(json!({
        "text":"x".repeat(PROMPT_TEXT_BYTES - 8),
        "attachments":[{"type":"text","mimeType":"text/plain","text":"x".repeat(64)}]}))
    .unwrap();

    assert!(fits.validate().is_ok());
    assert_eq!(over.validate(), Err(AgentSessionError::Rejected));
    assert_eq!(with_attachment.validate(), Err(AgentSessionError::Rejected));
}
