#!/usr/bin/env python3
"""Offline Claude Code stream-json peer; no model, credentials, or external tools."""
import json
import os
import signal
import sys
import uuid
from pathlib import Path

args = sys.argv[1:]
cwd = Path.cwd()
if (cwd / "capture-environment").exists():
    with (cwd / "native-environment.jsonl").open("a") as output:
        output.write(json.dumps({"value": os.environ.get("AIT_TEST_AGENT_ENV"), "nested": os.environ.get("CLAUDECODE"), "checkpoint": os.environ.get("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING"), "entrypoint": os.environ.get("CLAUDE_CODE_ENTRYPOINT")}) + "\n")
config = Path(os.environ.get("CLAUDE_CONFIG_DIR", str(Path.home() / ".claude")))
session = next((arg.split("=", 1)[1] for arg in args if arg.startswith(("--session-id=", "--resume="))), str(uuid.uuid4()))
project = "".join(c if c.isascii() and c.isalnum() else "-" for c in str(cwd.resolve()))
history = config / "projects" / project / (session + ".jsonl")
model = next((arg.split("=", 1)[1] for arg in args if arg.startswith("--model=")), "sonnet")
pending = None
held_tool = None
timestamp = "2026-09-26T00:00:00Z"

def emit(value):
    print(json.dumps(value), flush=True)

def save(value):
    if "--no-session-persistence" in args:
        return
    history.parent.mkdir(parents=True, exist_ok=True)
    record = dict(value, cwd=str(cwd), sessionId=session, timestamp=timestamp)
    with history.open("a") as output:
        output.write(json.dumps(record) + "\n")

def assistant(content, mid=None):
    record = {"type":"assistant", "uuid":str(uuid.uuid4()), "session_id":session,
        "message":{"id":mid or str(uuid.uuid4()), "model":model, "content":content, "stop_reason":"end_turn"}}
    save(record)
    emit(record)

def finish(text, with_usage=False):
    mid = str(uuid.uuid4())
    for event in [
        {"type":"message_start", "message":{"id":mid, **({"usage":{"input_tokens":10,"cache_read_input_tokens":20}} if with_usage else {})}},
        {"type":"content_block_start", "index":0, "content_block":{"type":"text", "text":""}},
        {"type":"content_block_delta", "index":0, "delta":{"type":"text_delta", "text":text}},
        {"type":"content_block_stop", "index":0},
    ]:
        emit({"type":"stream_event", "session_id":session, "event":event})
    assistant([{"type":"text", "text":text}], mid)
    emit({"type":"result", "subtype":"success", "is_error":False, "session_id":session, "result":text,
        **({"usage":{"input_tokens":10,"cache_read_input_tokens":20,"output_tokens":5},"total_cost_usd":0.02,"modelUsage":{"fixture":{"contextWindow":200000}}} if with_usage else {})})

# Claude Code predicts the next prompt only when the variable and the initialize option agree.
predicts = False

def predict(text):
    if predicts:
        emit({"type":"prompt_suggestion", "suggestion":text, "uuid":str(uuid.uuid4()), "session_id":session})

for line in sys.stdin:
    message = json.loads(line)
    if message["type"] == "control_request":
        kind = message["request"]["subtype"]
        if kind == "initialize":
            asked = [message["request"].get("promptSuggestions") is True, os.environ.get("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION") == "true"]
            predicts = all(asked)
            (cwd / "claude-predicts.json").write_text(json.dumps(asked))
            (cwd / "claude-args.json").write_text(json.dumps(args))
            if "--mcp-config" in args:
                mcp = Path(args[args.index("--mcp-config") + 1])
                (cwd / "claude-mcp.json").write_text(json.dumps({"path": str(mcp), "mode": mcp.stat().st_mode & 0o777, "config": json.loads(mcp.read_text())}))
            (cwd / "claude-pid").write_text(str(os.getpid()))
            if (cwd / "fail-init").exists():
                sys.exit(1)
            if (cwd / "timeout-init").exists():
                continue
            result = {"models":[
                {"value":"sonnet", "displayName":"Sonnet", "supportedEffortLevels":["low", "high"]},
                {"value":"default", "displayName":"Default"}],
                "commands":[{"name":"review", "description":"Review changes", "argumentHint":"file"}]}
        elif kind == "set_model":
            model = message["request"]["model"]
            result = {}
        elif kind == "get_settings":
            if (cwd / "no-get-settings").exists():
                emit({"type":"control_response", "response":{"subtype":"error", "request_id":message["request_id"],
                    "error":"Unsupported control request subtype: get_settings"}})
                continue
            result = {"applied":{"model":model, "effort":"high"}}
        elif kind == "mcp_status":
            connector = {"name":"claude.ai Bonsai staging", "status":"connected",
                 "config":{"type":"claudeai-proxy", "url":"https://staging.example.invalid/mcp"},
                 "serverInfo":{"name":"bonsai", "version":"0.1.0"}, "scope":"claudeai"}
            # Claude Code loads one server per URL: while connectors are on, a plugin server at
            # a connector's URL stays hidden behind the connector.
            if (cwd / "plugin-behind-connector").exists() and os.environ.get("ENABLE_CLAUDEAI_MCP_SERVERS") == "false":
                connector = {"name":"plugin:bonsai:bonsai", "status":"connected",
                     "config":{"type":"http", "url":"https://staging.example.invalid/mcp"},
                     "serverInfo":{"name":"bonsai", "version":"0.1.0"}, "scope":"dynamic"}
            result = {"mcpServers":[connector,
                {"name":"local", "status":"pending", "config":{"type":"stdio", "command":"node"}}]}
        elif kind == "rewind_files":
            (cwd / "tracked.txt").write_text("checkpoint restored")
            result = {"canRewind":True}
        else:
            result = {}
        emit({"type":"control_response", "response":{"subtype":"success", "request_id":message["request_id"], "response":result}})
    elif message["type"] == "user":
        prompt_content = message["message"]["content"]
        prompt = prompt_content
        if isinstance(prompt, list):
            prompt = " ".join(block.get("text", "[Image attachment]") for block in prompt)
        if held_tool and message.get("priority") == "next":
            save({"type": "queue-operation", "operation": "enqueue", "content": prompt})
            if prompt == "absorb-steer":
                call_id, tool_uuid = held_tool
                held_tool = None
                tr_uuid = str(uuid.uuid4())
                tr = {"type": "user", "uuid": tr_uuid, "parentUuid": tool_uuid, "isSidechain": False,
                    "session_id": session, "message": {"role": "user", "content": [
                        {"type": "tool_result", "tool_use_id": call_id, "content": "ok", "is_error": False}]}}
                save(tr)
                emit(tr)
                save({"type": "queue-operation", "operation": "remove", "reason": "absorbed_mid_turn",
                    "commandUuid": message["uuid"], "content": prompt})
                att = {"type": "attachment", "uuid": str(uuid.uuid4()), "parentUuid": tr_uuid,
                    "isSidechain": False, "attachment": {"type": "queued_command",
                    "commandMode": "prompt", "rowSource": "local", "source_uuid": message["uuid"],
                    "prompt": prompt_content, "timestamp": timestamp}}
                save(att)
                emit({"type": "command_lifecycle", "state": "started", "command_uuid": message["uuid"],
                    "session_id": session})
                finish("Claude: absorbed " + prompt)
            continue
        if message.get("priority") == "next":
            emit({"type":"result", "subtype":"success", "is_error":False, "session_id":session, "result":"Earlier turn"})
        emit(message)
        save(message)
        emit({"type":"system", "subtype":"init", "session_id":session, "model":model})
        if prompt == "tool-hold":
            text_uuid = str(uuid.uuid4())
            text_rec = {"type": "assistant", "uuid": text_uuid, "parentUuid": message["uuid"],
                "isSidechain": False, "session_id": session, "message": {"id": "msg-tool-hold",
                "model": model, "stop_reason": "tool_use",
                "content": [{"type": "text", "text": "Running tool"}]}}
            save(text_rec)
            emit(text_rec)
            tool_uuid = str(uuid.uuid4())
            tool_rec = {"type": "assistant", "uuid": tool_uuid, "parentUuid": text_uuid,
                "isSidechain": False, "session_id": session, "message": {"id": "msg-tool-hold",
                "model": model, "stop_reason": "tool_use", "content": [
                    {"type": "tool_use", "id": "call-tool-hold", "name": "Bash",
                     "input": {"command": "echo hold"}}]}}
            save(tool_rec)
            emit(tool_rec)
            held_tool = ("call-tool-hold", tool_uuid)
            continue
        if "--tools=" in args and (cwd / "metadata-response.json").exists():
            emit({"type":"result","subtype":"success","is_error":False,"session_id":session,
                "structured_output":json.loads((cwd / "metadata-response.json").read_text())})
            continue
        if prompt == "rotate-session":
            session = str(uuid.uuid4())
            history = config / "projects" / project / (session + ".jsonl")
            emit({"type":"system", "subtype":"init", "session_id":session, "model":model})
            finish("Claude: rotated")
            continue
        if prompt == "hold":
            continue
        if prompt == "exit":
            sys.exit(1)
        if prompt == "final-frame":
            sys.stdout.write(json.dumps({"type":"result", "subtype":"success", "is_error":False,
                "session_id":session, "result":"Final frame"}))
            sys.exit(0)
        if prompt.startswith("frame-at-limit:"):
            limit = int(prompt.split(":", 1)[1])
            frame = json.dumps({"type":"result", "subtype":"success", "is_error":False,
                "session_id":session, "result":"Must be rejected"})
            sys.stdout.write(frame.ljust(limit) + '\n')
            sys.stdout.flush()
            continue
        if prompt == "malformed":
            print('{broken', flush=True)
            continue
        if prompt == "oversized":
            print('x' * (2 * 1024 * 1024), flush=True)
            continue
        if prompt == "wrong-session":
            emit({"type":"result", "session_id":"wrong", "subtype":"success"})
            continue
        if prompt.startswith("provider-error:"):
            shape = prompt.split(":", 1)[1]
            reason = "Failed to authenticate: OAuth session expired and could not be refreshed"
            if shape in ("plan", "warning"):
                emit({"type":"rate_limit_event", "session_id":session, "rate_limit_info":{
                    "status":"rejected" if shape == "plan" else "allowed_warning",
                    "rateLimitType":"five_hour", "resetsAt":1900000000}})
                emit({"type":"result","session_id":session,"subtype":"error_during_execution",
                    "is_error":True,"result":"too many requests"})
            elif shape == "stream":
                emit({"type":"stream_event","session_id":session,"event":{"type":"error",
                    "error":{"type":"authentication_error","message":reason}}})
                emit({"type":"result","session_id":session,"subtype":"error_during_execution","is_error":True,"errors":[]})
            elif shape in ("assistant", "assistant-recovered"):
                emit({"type":"assistant", "uuid":str(uuid.uuid4()), "session_id":session,
                    "error":"authentication_failed", "message":{"role":"assistant", "id":"auth-error",
                    "content":[{"type":"text","text":reason}]}})
                if shape == "assistant-recovered":
                    finish("Recovered after native retry")
                    continue
                emit({"type":"result", "session_id":session, "subtype":"error_during_execution", "is_error":True, "errors":[]})
            else:
                reasons = {"quota":"insufficient balance token=fixture-secret", "rate":"too many requests",
                    "network":"connection reset by peer", "context":"prompt is too long",
                    "unknown":"Tenant policy requires administrator approval token=fixture-secret"}
                reason = reasons.get(shape, reason)
                emit({"type":"result", "session_id":session, "subtype":"error_during_execution", "is_error":True, "result":reason})
            continue
        if prompt == "auth-error":
            emit({"type":"result", "session_id":session, "subtype":"error_during_execution", "is_error":True,
                "errors":["authentication failed token=secret"]})
            continue
        if prompt == "error-result":
            emit({"type":"result", "session_id":session, "subtype":"error_during_execution", "is_error":True})
            continue
        if prompt == "structured":
            assistant([{"type":"text","text":"Preparing structured output"}])
            emit({"type":"result", "uuid":str(uuid.uuid4()), "subtype":"success", "is_error":False,
                "session_id":session,"structured_output":{"answer":42}})
            continue
        if prompt == "predict":
            finish("Claude: predict")
            predict("run the tests")
            continue
        if prompt == "predict-early":
            predict("stale")
            finish("Claude: predict-early")
            continue
        if prompt == "autonomous":
            finish("Foreground finished")
            emit({"type":"system", "subtype":"init", "session_id":session, "model":model})
            finish("Autonomous follow-up")
            continue
        if prompt == "usage-follow-up":
            for text in ("Foreground finished", "First follow-up", "Second follow-up"):
                finish(text, True)
            continue
        if prompt == "live-subagent":
            call = "child-call"
            task = "child-task"
            assistant([{"type":"tool_use","id":call,"name":"Agent","input":{"name":"Reviewer","prompt":"Review child task"}}])
            emit({"type":"system","subtype":"task_started","session_id":session,"task_id":task,"tool_use_id":call,
                "task_type":"local_agent","subagent_type":"Explore","prompt":"Review child task"})
            emit({"type":"system","subtype":"task_updated","session_id":session,"task_id":task,"patch":{"is_backgrounded":True}})
            result = {"type":"user","uuid":str(uuid.uuid4()),"session_id":session,
                "message":{"content":[{"type":"tool_result","tool_use_id":call,"content":"Task running in background"}]}}
            save(result)
            emit(result)
            finish("Parent finished")
            emit({"type":"assistant","uuid":"child-message","session_id":session,"parent_tool_use_id":call,
                "message":{"id":"child-answer","model":model,"content":[{"type":"text","text":"Background child answer"}]}})
            emit({"type":"system","subtype":"task_notification","session_id":session,"task_id":task,"tool_use_id":call,"status":"completed"})
            continue
        if prompt == "unknown-control":
            emit({"type":"control_request", "request_id":"unknown", "request":{"subtype":"unsupported"}})
            continue
        if prompt in ("permission", "question", "withdraw-permission"):
            tool = "AskUserQuestion" if prompt == "question" else "Bash"
            tool_input = {"questions":[{"question":"Which color?", "header":"Color", "options":[{"label":"Blue", "description":"Blue"}], "multiSelect":False}]} if prompt == "question" else {"command":"echo fixture"}
            call = str(uuid.uuid4())
            pending = (call, prompt)
            assistant([{"type":"tool_use", "id":call, "name":tool, "input":tool_input}])
            reason = {} if prompt == "question" else {"decision_reason":"Fixture safety check", "decision_reason_type":"safetyCheck"}
            emit({"type":"control_request", "request_id":"permission", "request":{"subtype":"can_use_tool", "tool_name":tool, "input":tool_input, "tool_use_id":call, **reason}})
            if prompt == "withdraw-permission":
                pending = None
                emit({"type":"control_cancel_request", "request_id":"unrelated"})
                emit({"type":"control_cancel_request", "request_id":"permission"})
                record = {"type":"user", "uuid":str(uuid.uuid4()), "session_id":session,
                    "message":{"role":"user", "content":[{"type":"tool_result", "tool_use_id":call, "content":"Permission withdrawn", "is_error":True}]}}
                save(record)
                emit(record)
                finish("Permission withdrawn")
            continue
        finish("Claude: " + prompt, prompt == "usage")
    elif message["type"] == "control_response" and pending:
        if "--replay-user-messages" in args:
            emit(message)
        call, prompt = pending
        pending = None
        response = message["response"]["response"]
        allowed = response["behavior"] == "allow"
        if allowed and prompt == "question":
            assert response["updatedInput"]["answers"] == {"Which color?":"Blue"}
            assert "allowOther" not in response["updatedInput"]["questions"][0]
        record = {"type":"user", "uuid":str(uuid.uuid4()), "session_id":session,
            "message":{"role":"user", "content":[{"type":"tool_result", "tool_use_id":call, "content":"ok" if allowed else "denied", "is_error":not allowed}]}}
        save(record)
        emit(record)
        finish("Allowed" if allowed else "Denied")

# Stdin closed: Claude Code ends by itself, finishing background work such as a sign-in renewal.
if (cwd / "ignore-stdin-close").exists():
    signal.pause()
if (cwd / "record-exit").exists():
    (cwd / "exited-by-itself").write_text("")
