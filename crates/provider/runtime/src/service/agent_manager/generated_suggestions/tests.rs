use super::*;

#[test]
fn the_model_reads_the_start_of_the_prompt_and_the_end_of_the_reply() {
    assert_eq!(
        context(Some("fix the build"), "Fixed. Want me to commit?"),
        "User's last message:\nfix the build\n\nAgent's final reply:\nFixed. Want me to commit?"
    );
    assert_eq!(context(None, "Done."), "Agent's final reply:\nDone.");

    let prompt = format!("{}{}", "好".repeat(USER_CHARS), "dropped");
    let reply = format!("{}{}", "dropped", "完".repeat(REPLY_CHARS));
    let read = context(Some(&prompt), &reply);
    assert!(read.contains(&"好".repeat(USER_CHARS)));
    assert!(read.ends_with(&"完".repeat(REPLY_CHARS)));
    assert!(!read.contains("dropped"));
}

#[test]
fn the_model_reads_neither_envelopes_nor_credentials() {
    let occurrence = domain::input_envelope::schedule("schedule-1", "run-1", None, "check CI");
    let read = context(Some(&occurrence), "Run with token=abc123 and retry.");
    assert!(read.starts_with("User's last message:\ncheck CI\n\n"));
    assert!(!read.contains("ait-input"));
    assert!(!read.contains("abc123"));
}
