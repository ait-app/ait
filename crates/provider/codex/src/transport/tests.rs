//! Offline equivalents of Paseo's app-server transport and JSONL framing contracts.

use super::*;

struct Fixture {
    _root: tempfile::TempDir,
    transport: Transport,
}

#[test]
fn only_thread_loading_gets_the_native_project_instruction_budget() {
    for agent in [None, Some("codex/0.176.0"), Some("unknown")] {
        assert_eq!(
            instruction_budget(agent, "thread/start", &json!({})),
            Duration::ZERO
        );
    }
    let agent = Some("ait/0.177.3");
    for method in ["thread/start", "thread/resume", "thread/fork"] {
        assert_eq!(
            instruction_budget(agent, method, &json!({})),
            Duration::from_mins(5)
        );
    }
    for (method, params) in [
        ("thread/start", json!({"ephemeral":true})),
        (
            "thread/start",
            json!({"config":{"project_doc_max_bytes":0}}),
        ),
        ("thread/read", json!({})),
        ("turn/start", json!({})),
        ("turn/interrupt", json!({})),
    ] {
        assert_eq!(instruction_budget(agent, method, &params), Duration::ZERO);
    }
}

#[tokio::test]
async fn resume_writer_conflict_is_precise_and_keeps_transport_usable() {
    for (method, code, message, expected) in [
        (
            "thread/resume",
            -32600,
            "thread fixture already has an active writer",
            AgentSessionError::Busy,
        ),
        (
            "thread/resume",
            -32600,
            "thread another already has an active writer",
            AgentSessionError::Rejected,
        ),
        (
            "thread/resume",
            -32603,
            "thread fixture already has an active writer",
            AgentSessionError::Rejected,
        ),
        (
            "thread/read",
            -32600,
            "thread fixture already has an active writer",
            AgentSessionError::Rejected,
        ),
    ] {
        let error = json!({"code":code,"message":message});
        let mut fixture = Fixture::new(&format!(
            "request = receive()\nsend({{'id':request['id'],'error':{error}}})\n\
             request = receive()\nsend({{'id':request['id'],'result':{{}}}})\nreceive()"
        ));
        assert_eq!(
            fixture
                .transport
                .request(method, json!({"threadId":"fixture"}))
                .await,
            Err(expected)
        );
        fixture.request().await.unwrap();
        fixture.transport.close().await.unwrap();
    }
}

impl Fixture {
    fn new(body: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        // Execute the stable interpreter; the per-test script is only read as data.
        let script = root.path().join("app-server");
        let source = format!(
            "import json, os, sys, time\n\
             def receive(): return json.loads(sys.stdin.readline())\n\
             def send(value): print(json.dumps(value), flush=True)\n{body}\n"
        );
        std::fs::write(script, source).unwrap();
        let transport = Transport::spawn(
            Path::new("python3"),
            Launch {
                cwd: root.path().to_str().unwrap(),
                goals: false,
                confinement: None,
                workspace_id: None,
            },
            Duration::from_secs(3),
            &provider_core::ports::environment::AgentEnvironment::default(),
        )
        .unwrap();
        Self {
            _root: root,
            transport,
        }
    }

    async fn request(&mut self) -> Result<Value, AgentSessionError> {
        self.transport.request("model/list", json!({})).await
    }

    async fn event(&mut self) -> Result<Value, AgentSessionError> {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if let Some(event) = self.transport.poll()? {
                    return Ok(event);
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn initialize_sends_experimental_capabilities_then_initialized_notification() {
    let mut fixture = Fixture::new(
        "first = receive()\nsend({'id': first['id'], 'result': {}})\n\
         initialized = receive()\nnext_request = receive()\n\
         send({'id': next_request['id'], 'result': [first, initialized]})",
    );
    fixture.transport.initialize().await.unwrap();
    let observed = fixture.request().await.unwrap();
    assert_eq!(observed[0]["method"], "initialize");
    assert_eq!(
        observed[0]["params"]["clientInfo"],
        json!({"name":"ait","title":"Ait","version":env!("CARGO_PKG_VERSION")})
    );
    assert_eq!(
        observed[0]["params"]["capabilities"]["experimentalApi"],
        true
    );
    assert_eq!(observed[1], json!({"method":"initialized","params":{}}));
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn bytewise_utf8_and_crlf_output_preserves_the_response() {
    // Pipes can coalesce writes; this checks a bytewise producer, not fixed reader boundaries.
    let mut fixture = Fixture::new(
        "request = receive()\n\
         response = (json.dumps({'id': request['id'], 'result': '你好\\n世界'}, ensure_ascii=False) + '\\r\\n').encode()\n\
         for byte in response: os.write(sys.stdout.fileno(), bytes([byte]))",
    );
    assert_eq!(fixture.request().await.unwrap(), "你好\n世界");
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn supported_notifications_before_acknowledgment_keep_source_order() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         send({'method': 'item/agentMessage/delta', 'params': {'delta': 'first'}})\n\
         send({'method': 'item/completed', 'params': {'id': 'second'}})\n\
         send({'id': request['id'], 'result': {'accepted': True}})\n\
         send({'method': 'turn/completed', 'params': {'id': 'third'}})",
    );
    assert_eq!(fixture.request().await.unwrap()["accepted"], true);
    assert_eq!(fixture.event().await.unwrap()["params"]["delta"], "first");
    assert_eq!(fixture.event().await.unwrap()["params"]["id"], "second");
    assert_eq!(fixture.event().await.unwrap()["params"]["id"], "third");
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn legacy_mirror_and_unrelated_notifications_do_not_duplicate_output() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         send({'method': 'codex/event/agent_message_delta', 'params': {'delta': 'duplicate'}})\n\
         send({'method': 'thread/tokenUsage/updated', 'params': {}})\n\
         send({'method': 'item/agentMessage/delta', 'params': {'delta': 'actual'}})\n\
         send({'id': request['id'], 'result': {}})\nreceive()",
    );
    fixture.request().await.unwrap();
    assert_eq!(
        fixture.event().await.unwrap()["method"],
        "thread/tokenUsage/updated"
    );
    assert_eq!(fixture.event().await.unwrap()["params"]["delta"], "actual");
    assert_eq!(fixture.transport.poll().unwrap(), None);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn native_approval_before_response_survives_and_can_be_answered() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         send({'id': 'permission-id', 'method': 'item/commandExecution/requestApproval', 'params': {'command': 'pwd'}})\n\
         send({'id': request['id'], 'result': {}})\n\
         answer = receive()\nsend({'method': 'item/completed', 'params': answer})",
    );
    fixture.request().await.unwrap();
    let approval = fixture.event().await.unwrap();
    assert_eq!(approval["id"], "permission-id");
    fixture
        .transport
        .respond(&approval["id"], json!({"decision":"decline"}))
        .await
        .unwrap();
    let answered = fixture.event().await.unwrap();
    assert_eq!(
        answered["params"],
        json!({"id":"permission-id","result":{"decision":"decline"}})
    );
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn queued_approval_reply_is_written_before_polling_subsequent_events() {
    let mut fixture = Fixture::new(
        "answer = receive()\nsend({'method': 'item/completed', 'params': answer})\nreceive()",
    );
    fixture
        .transport
        .queue_response(&json!(7), json!({"action":"accept","content":{}}))
        .unwrap();
    assert_eq!(
        fixture.transport.queue_response(&json!(8), json!({})),
        Err(AgentSessionError::Failed)
    );
    assert_eq!(
        fixture.event().await.unwrap()["params"],
        json!({"id":7,"result":{"action":"accept","content":{}}})
    );
    fixture.transport.close().await.unwrap();
    assert_eq!(
        fixture.transport.queue_response(&json!(8), json!({})),
        Err(AgentSessionError::Failed)
    );
}

#[tokio::test]
async fn exhausted_stdout_marks_the_transport_closed() {
    let mut fixture = Fixture::new("pass");
    fixture.transport.child.wait().await.unwrap();
    assert_eq!(fixture.event().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.closed);
    assert!(fixture.transport.diagnostics.failure().is_some());
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn queued_approval_write_failure_is_reported_by_poll() {
    let mut fixture = Fixture::new("time.sleep(60)");
    fixture.transport.child.kill().await.unwrap();
    fixture
        .transport
        .queue_response(&json!(7), json!({"action":"accept","content":{}}))
        .unwrap();
    assert_eq!(fixture.event().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.closed);
    assert!(fixture.transport.diagnostics.failure().is_some());
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn rejection_keeps_transport_usable_and_increments_request_ids() {
    let mut fixture = Fixture::new(
        "first = receive()\nsend({'id': first['id'], 'error': {'code': -32602}})\n\
         second = receive()\nsend({'id': second['id'], 'result': second})",
    );
    assert_eq!(fixture.request().await, Err(AgentSessionError::Rejected));
    assert!(!fixture.transport.closed);
    assert_eq!(fixture.request().await.unwrap()["id"], 2);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn rejected_request_preserves_native_reason_and_http_status_for_display() {
    let mut fixture = Fixture::new(
        "request = receive()\nsend({'id': request['id'], 'error': {\n\
         'code': -32000, 'message': 'request body too large token=private-value',\n\
         'data': {'codexErrorInfo': {'httpConnectionFailed': {'httpStatusCode': 413}}}}})\nreceive()",
    );

    assert_eq!(fixture.request().await, Err(AgentSessionError::Rejected));

    let message = fixture.transport.failure.message().unwrap();
    assert!(message.contains("HTTP 413"));
    assert!(message.contains("RPC -32000"));
    assert!(message.contains("request body too large"));
    assert!(!message.contains("private-value"));
    assert!(!format!("{:?}", fixture.transport).contains("private-value"));
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn definite_steer_rejection_preserves_queued_completion_and_transport() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         send({'method': 'turn/completed', 'params': {'turnId': 'old'}})\n\
         send({'id': request['id'], 'error': {'code': -32600, 'message': 'no active turn to steer'}})\n\
         next_request = receive()\nsend({'id': next_request['id'], 'result': {}})",
    );
    assert_eq!(
        fixture.transport.request("turn/steer", json!({})).await,
        Err(AgentSessionError::Rejected)
    );
    assert_eq!(fixture.event().await.unwrap()["params"]["turnId"], "old");
    fixture.request().await.unwrap();
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn ambiguous_steer_error_closes_the_transport_without_retry() {
    let mut fixture = Fixture::new(
        "request = receive()\nsend({'id': request['id'], 'error': {'code': -32603}})\nreceive()",
    );
    assert_eq!(
        fixture.transport.request("turn/steer", json!({})).await,
        Err(AgentSessionError::Failed)
    );
    assert!(fixture.transport.closed);
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert_eq!(fixture.transport.sequence, 1);
}

#[tokio::test]
async fn malformed_stdout_fails_closed_without_accepting_a_later_response() {
    // Rust intentionally fails closed rather than applying Paseo's stdout-noise recovery.
    let mut fixture = Fixture::new(
        "request = receive()\nprint('localized diagnostic', flush=True)\n\
         send({'id': request['id'], 'result': {'mustNotAccept': True}})",
    );
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.closed);
}

#[tokio::test]
async fn mismatched_response_id_fails_closed() {
    let mut fixture =
        Fixture::new("request = receive()\nsend({'id': request['id'] + 1, 'result': {}})");
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.closed);
}

#[tokio::test]
async fn missing_response_result_fails_closed() {
    let mut fixture = Fixture::new("request = receive()\nsend({'id': request['id']})");
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.closed);
}

#[tokio::test]
async fn unterminated_frame_at_eof_does_not_complete_the_request() {
    let mut fixture = Fixture::new(
        "request = receive()\nsys.stdout.write(json.dumps({'id': request['id'], 'result': {}}))\nsys.stdout.flush()",
    );
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
}

#[tokio::test]
async fn large_image_before_acknowledgment_preserves_transport_and_event_order() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         image = {'type': 'imageGeneration', 'id': 'image', 'savedPath': '/tmp/generated.png', 'result': 'a' * (3 * 1024 * 1024)}\n\
         send({'method': 'codex/event/item_completed', 'params': {'item': image}})\n\
         send({'method': 'item/completed', 'params': {'item': image}})\n\
         send({'id': request['id'], 'result': {'accepted': True}})\n\
         send({'method': 'turn/completed', 'params': {'turnId': 'finished'}})\n\
         next_request = receive()\nsend({'id': next_request['id'], 'result': {}})\nreceive()",
    );
    assert_eq!(fixture.request().await.unwrap()["accepted"], true);
    let image = fixture.event().await.unwrap();
    assert_eq!(image["method"], "item/completed");
    assert_eq!(
        image["params"]["item"]["result"].as_str().unwrap().len(),
        3 * 1024 * 1024
    );
    assert_eq!(fixture.event().await.unwrap()["method"], "turn/completed");
    fixture.request().await.unwrap();
    assert_eq!(fixture.transport.poll().unwrap(), None);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn large_history_response_is_not_limited_by_the_outgoing_request_budget() {
    let mut fixture = Fixture::new(
        "request = receive()\nsend({'id': request['id'], 'result': 'x' * (8 * 1024 * 1024)})\nreceive()",
    );
    assert_eq!(
        fixture.request().await.unwrap().as_str().unwrap().len(),
        8 * 1024 * 1024
    );
    assert!(!fixture.transport.closed);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn oversized_outgoing_request_is_not_written_and_closes_transport() {
    let mut fixture =
        Fixture::new("first = receive()\nsend({'id': first['id'], 'result': first})\nreceive()");
    let oversized = json!({"id":999,"method":"turn/start","params":{
        "text":"x".repeat(MAX_OUTBOUND_FRAME)
    }});
    assert_eq!(
        write(&fixture.transport.input, &oversized).await,
        Err(AgentSessionError::Failed)
    );
    // A normal round trip proves rejected bytes did not reach the peer before teardown.
    assert_eq!(
        fixture.request().await.unwrap(),
        json!({"id":1,"method":"model/list","params":{}})
    );
    assert_eq!(
        fixture
            .transport
            .request("turn/start", oversized["params"].clone())
            .await,
        Err(AgentSessionError::Failed)
    );
    assert!(fixture.transport.closed);
}

#[tokio::test]
async fn notification_queue_accepts_its_exact_capacity_before_acknowledgment() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         for index in range(128): send({'method': 'item/agentMessage/delta', 'params': {'index': index}})\n\
         send({'id': request['id'], 'result': {}})",
    );
    fixture.request().await.unwrap();
    for expected in 0..MAX_EVENTS {
        assert_eq!(fixture.event().await.unwrap()["params"]["index"], expected);
    }
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn realtime_close_preserves_spilled_text_and_canonical_speech_in_order() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         for index in range(512): send({'method':'item/agentMessage/delta','params':{'index':index}})\n\
         send({'method':'thread/realtime/item/completed','params':{'threadId':'voice','index':512}})\n\
         send({'method':'thread/realtime/outputAudio/delta','params':{'threadId':'voice'}})\n\
         send({'method':'thread/realtime/closed','params':{'threadId':'voice'}})\n\
         send({'method':'item/completed','params':{'index':513}})\n\
         send({'id':request['id'],'result':{}})\nreceive()",
    );
    fixture.request().await.unwrap();
    fixture
        .transport
        .wait_realtime_closed("voice")
        .await
        .unwrap();
    for expected in 0..514 {
        assert_eq!(fixture.event().await.unwrap()["params"]["index"], expected);
    }
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn notification_burst_before_ack_preserves_output_and_connection() {
    let mut fixture = Fixture::new(
        "request = receive()\n\
         for index in range(1024): send({'method': 'item/agentMessage/delta', 'params': {'index': index}})\n\
         send({'id': request['id'], 'result': {}})\n\
         followup = receive()\nsend({'id': followup['id'], 'result': {'usable': True}})\nreceive()",
    );
    fixture.request().await.unwrap();
    for index in 0..1024 {
        assert_eq!(fixture.event().await.unwrap()["params"]["index"], index);
    }
    assert_eq!(fixture.request().await.unwrap()["usable"], true);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn exited_child_fails_pending_request_and_is_reaped() {
    let mut fixture = Fixture::new("receive()\nsys.exit(7)");
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.child.id().is_none());
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn request_timeout_closes_and_reaps_unresponsive_child() {
    let mut fixture = Fixture::new("receive()\ntime.sleep(60)");
    fixture.transport.deadline = Duration::from_millis(100);
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert!(fixture.transport.child.id().is_none());
}

#[tokio::test]
async fn close_is_idempotent_and_subsequent_requests_and_responses_fail_immediately() {
    let mut fixture = Fixture::new("receive()");
    fixture.transport.close().await.unwrap();
    fixture.transport.close().await.unwrap();
    assert_eq!(fixture.request().await, Err(AgentSessionError::Failed));
    assert_eq!(
        fixture.transport.respond(&json!(7), json!({})).await,
        Err(AgentSessionError::Failed)
    );
    assert_eq!(fixture.transport.sequence, 0);
    assert!(fixture.transport.child.id().is_none());
}

#[tokio::test]
async fn unsupported_native_interaction_is_rejected_and_terminates_the_stream() {
    let mut fixture = Fixture::new(
        "send({'id': 7, 'method': 'item/permissions/requestApproval', 'params': {}})\n\
         response = receive()\n\
         assert response == {'id': 7, 'error': {'code': -32601, 'message': 'Provider interaction is not supported'}}",
    );
    assert_eq!(
        fixture.event().await.unwrap()["method"],
        "server/unsupportedRequest"
    );
    let exit = tokio::time::timeout(Duration::from_secs(3), fixture.transport.child.wait())
        .await
        .unwrap()
        .unwrap();
    assert!(exit.success());
    assert_eq!(fixture.transport.poll(), Err(AgentSessionError::Failed));
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn background_request_response_survives_foreground_request_and_arrives_via_poll() {
    let mut fixture = Fixture::new(
        "bg = receive()\n\
         fg = receive()\n\
         send({'id': bg['id'], 'result': {'text': 'next step'}})\n\
         send({'id': fg['id'], 'result': {'ok': True}})\n\
         bg2 = receive()\n\
         send({'id': bg2['id'], 'result': {'text': 'direct'}})",
    );
    let first_id = fixture
        .transport
        .send_background("thread/sample", json!({"threadId": "t1"}))
        .await
        .unwrap();
    let fg = fixture.request().await.unwrap();
    assert_eq!(fg["ok"], true);
    let first_reply = fixture.event().await.unwrap();
    assert_eq!(first_reply["id"], first_id);
    assert_eq!(first_reply["result"]["text"], "next step");
    fixture.transport.finish_background(first_id);

    let second_id = fixture
        .transport
        .send_background("thread/sample", json!({"threadId": "t1"}))
        .await
        .unwrap();
    let second_reply = fixture.event().await.unwrap();
    assert_eq!(second_reply["id"], second_id);
    assert_eq!(second_reply["result"]["text"], "direct");
    fixture.transport.finish_background(second_id);
    fixture.transport.close().await.unwrap();
}

/// Python statements that write `frame` (a `bytes` name) padded with JSON whitespace to exactly
/// `size` bytes, then a newline, without holding the padding in the peer's memory.
fn padded_line(frame: &str, size: usize) -> String {
    format!(
        "sys.stdout.buffer.write({frame})\n\
         padding, chunk = {size} - len({frame}), b' ' * (1024 * 1024)\n\
         for _ in range(padding // len(chunk)): sys.stdout.buffer.write(chunk)\n\
         sys.stdout.buffer.write(b' ' * (padding % len(chunk)) + b'\\n')\n\
         sys.stdout.buffer.flush()"
    )
}

#[tokio::test]
async fn stdout_line_over_the_limit_fails_only_its_own_session() {
    let mut healthy = Fixture::new(
        "while True:\n    request = receive()\n    send({'id': request['id'], 'result': {'usable': True}})",
    );
    // The line holds a complete response and ends one byte past the limit, so accepting its
    // prefix, or resynchronizing on the response after it, would both complete the request.
    let mut oversized = Fixture::new(&format!(
        "request = receive()\n\
         frame = json.dumps({{'id': request['id'], 'result': {{'mustNotAccept': True}}}}).encode()\n\
         {}\nsys.stdout.buffer.write(frame + b'\\n')\nsys.stdout.buffer.flush()",
        padded_line("frame", MAX_INBOUND_FRAME)
    ));
    oversized.transport.deadline = Duration::from_secs(60);

    assert_eq!(oversized.request().await, Err(AgentSessionError::Failed));

    assert!(oversized.transport.closed);
    assert_eq!(
        oversized.transport.diagnostics.failure().unwrap().category,
        Category::Protocol
    );
    assert!(oversized.transport.child.id().is_none());
    assert_eq!(oversized.request().await, Err(AgentSessionError::Failed));
    // The reader of another session in the same process keeps delivering frames.
    assert_eq!(healthy.request().await.unwrap()["usable"], true);
    healthy.transport.close().await.unwrap();
}

#[tokio::test]
async fn stdout_line_at_the_limit_is_delivered_and_keeps_the_transport_usable() {
    let mut fixture = Fixture::new(&format!(
        "request = receive()\n\
         frame = json.dumps({{'id': request['id'], 'result': {{'accepted': True}}}}).encode()\n\
         {}\nfollowup = receive()\nsend({{'id': followup['id'], 'result': {{'usable': True}}}})\n\
         receive()",
        padded_line("frame", MAX_INBOUND_FRAME - 1)
    ));
    fixture.transport.deadline = Duration::from_secs(60);

    assert_eq!(fixture.request().await.unwrap()["accepted"], true);

    assert!(!fixture.transport.closed);
    assert_eq!(fixture.transport.diagnostics.failure(), None);
    assert_eq!(fixture.request().await.unwrap()["usable"], true);
    fixture.transport.close().await.unwrap();
}

#[tokio::test]
async fn history_response_larger_than_any_outgoing_frame_is_delivered_intact() {
    // One response can carry the images of several prompts, each admitted up to the outgoing
    // budget, so it must pass where the 8 MiB ACP limit or the outgoing budget would cut it.
    let size = MAX_OUTBOUND_FRAME + 1024 * 1024;
    let mut fixture = Fixture::new(&format!(
        "request = receive()\n\
         sys.stdout.write('{{\"id\": %d, \"result\": \"' % request['id'])\n\
         for _ in range({size} // (1024 * 1024)): sys.stdout.write('x' * (1024 * 1024))\n\
         sys.stdout.write('\"}}\\n')\nsys.stdout.flush()\nreceive()"
    ));
    fixture.transport.deadline = Duration::from_secs(60);

    assert_eq!(
        fixture.request().await.unwrap().as_str().unwrap().len(),
        size
    );

    assert!(!fixture.transport.closed);
    fixture.transport.close().await.unwrap();
}
