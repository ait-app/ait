use anyhow::{Context, Result};

use super::*;

#[test]
fn validates_script_and_deadline() {
    for value in [
        json!({}),
        json!({"command":" "}),
        json!({"command":"a\0b"}),
        json!({"command":"echo \u{202e}"}),
        json!({"command":"x".repeat(MAX_COMMAND + 1)}),
        json!({"command":"ls","timeout":0}),
        json!({"command":"ls","timeout":601}),
        json!({"command":"ls","timeout":"10"}),
    ] {
        assert!(arguments(value.as_object().expect("args")).is_none());
    }
}

#[tokio::test]
async fn large_output_keeps_tail_and_does_not_forward_daemon_environment() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let args = json!({"command":"printf '%120000s' x; printf 'end' >&2; test -z \"$CARGO_MANIFEST_DIR$BASH_ENV\""});
    let result = run(
        executable().context("bash")?,
        dir.path(),
        args.as_object().context("args")?,
        &CancellationToken::new(),
    )
    .await;
    assert!(!result.is_error());
    assert_eq!(result.details["exitCode"], 0);
    assert_eq!(result.details["truncated"], true);
    let output = result.details["output"].as_str().context("output")?;
    assert!(output.starts_with("[Earlier output truncated]"));
    assert!(output.ends_with("xend"));
    assert!(output.len() <= MAX_TEXT + 32);
    Ok(())
}

#[tokio::test(start_paused = true)]
async fn times_out_and_reaps_the_child() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let args = json!({"command":"while :; do :; done","timeout":1});
    let result = run(
        executable().context("bash")?,
        dir.path(),
        args.as_object().context("args")?,
        &CancellationToken::new(),
    )
    .await; // virtual time
    assert!(result.is_error());
    assert_eq!(result.details["output"], "Command timed out");
    assert!(result.details["exitCode"].is_null());
    Ok(())
}

#[tokio::test]
async fn returning_from_a_script_closes_inherited_background_pipes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let args = json!({"command":"(while :; do :; done) & printf done","timeout":5});
    let result = run(
        executable().context("bash")?,
        dir.path(),
        args.as_object().context("args")?,
        &CancellationToken::new(),
    )
    .await;
    assert_eq!(result.details["output"], "done");
    assert!(!result.is_error());
    Ok(())
}
