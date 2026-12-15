use provider_core::ports::diagnostics::Category;
use tokio::process::Command;

use super::*;

fn transport(script: &str) -> Transport {
    let mut command = Command::new("python3");
    command.args(["-c", script]);
    Transport::spawn(command, ".", Duration::from_secs(3), "test").unwrap()
}

#[tokio::test]
async fn a_final_frame_without_a_newline_is_delivered_before_closed() {
    let mut transport = transport(
        r#"import sys
print('{"jsonrpc":"2.0","method":"first"}')
sys.stdout.write('{"jsonrpc":"2.0","method":"last"}')
"#,
    );
    assert!(transport.process_group().is_some());
    assert_eq!(transport.receive().await.unwrap()["method"], "first");
    assert_eq!(transport.receive().await.unwrap()["method"], "last");
    assert_eq!(transport.receive().await, Err(AgentSessionError::Failed));
    assert_eq!(
        transport.diagnostics.failure().unwrap().category,
        Category::Closed
    );
    transport.close().await.unwrap();
    assert_eq!(transport.process_group(), None);
}

#[tokio::test]
async fn a_frame_at_the_read_limit_is_not_treated_as_eof() {
    let mut transport = transport(&format!(
        r#"import sys
frame = '{{"jsonrpc":"2.0","method":"oversized"}}'
sys.stdout.write(frame.ljust({MAX_FRAME}) + '\n{{"jsonrpc":"2.0","method":"next"}}\n')
"#,
    ));
    assert_eq!(transport.receive().await, Err(AgentSessionError::Failed));
    assert_eq!(
        transport.diagnostics.failure().unwrap().category,
        Category::Protocol
    );
    transport.close().await.unwrap();
}

#[tokio::test]
async fn only_target_replay_progress_renews_the_idle_deadline() {
    for matching in [true, false] {
        let mut transport = transport("import sys\nsys.stdin.read()");
        let (frames, receiver) = mpsc::channel(4);
        transport.messages = receiver;
        let (observed, mut progress) = mpsc::unbounded_channel();
        let pending = tokio::spawn(async move {
            let result = transport
                .load_session(json!({"sessionId":"target"}), |_| {
                    observed.send(()).unwrap();
                    Ok(())
                })
                .await;
            let _ = transport.close().await;
            result
        });
        let update = |session: &str| json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"agent_message_chunk"}}});
        frames.send(update("target")).await.unwrap();
        progress.recv().await.unwrap();
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(2)).await; // virtual time
        frames
            .send(update(if matching { "target" } else { "other" }))
            .await
            .unwrap();
        progress.recv().await.unwrap();
        tokio::time::advance(Duration::from_secs(2)).await; // virtual time
        if matching {
            frames
                .send(json!({"id":"ait-1","result":{"sessionId":"target"}}))
                .await
                .unwrap();
        }
        tokio::time::resume();
        let result = pending.await.unwrap();
        if matching {
            assert_eq!(result.unwrap()["sessionId"], "target");
        } else {
            assert_eq!(result, Err(AgentSessionError::Failed));
        }
    }
}
