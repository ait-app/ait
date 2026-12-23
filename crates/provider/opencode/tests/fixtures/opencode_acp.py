#!/usr/bin/env python3
"""Immutable, offline OpenCode ACP fixture; state stays in the temporary test root."""
import json
import os
import pathlib
import sys
import time

sys.dont_write_bytecode = True

root = pathlib.Path(os.environ.get("AIT_ACP_FIXTURE_ROOT", pathlib.Path(sys.argv[0]).parent))
state_path = root / "native-fixture.json"
log_path = root / "requests.jsonl"
with (root / "pids.txt").open("a") as output:
    output.write(str(os.getpid()) + "\n")
if sys.argv[1:] == ["--version"]:
    print(os.environ.get("AIT_ACP_VERSION", "2.0.25"))
    sys.exit(0)
if sys.argv[1:2] in (["models"], ["agent"]) and os.environ.get("AIT_ACP_SCENARIO") == "catalog-parallel":
    phase, other = ("models", "agents") if sys.argv[1] == "models" else ("agents", "models")
    (root / (phase + ".entered")).touch()
    deadline = time.monotonic() + 5
    while not (root / (other + ".entered")).exists():
        if time.monotonic() >= deadline:
            sys.exit(1)
        time.sleep(0.01)
if sys.argv[1:2] == ["models"]:
    print("local/model")
    if "--verbose" in sys.argv:
        print(json.dumps({"name": "Local model", "variants": {"high": {}, "disabled": {"disabled": True}}}))
        print("local/second")
        print(json.dumps({"name": "Second model"}))
    sys.exit(0)
if sys.argv[1:] == ["agent", "list"]:
    print('build (primary)\n  []\nplan (primary)\n  []\ncustom (all)\n  []\nsummary (primary)\n  []\nexplore (subagent)\n  []')
    sys.exit(0)
if sys.argv[1:3] == ["debug", "agent"]:
    print(json.dumps({"name": sys.argv[-1], "hidden": sys.argv[-1] == "summary", "description": "Native agent"}))
    sys.exit(0)
def confinement():
    """Workspace and write-confinement evidence of this native process."""
    evidence = {"workspace": os.environ.get("AIT_WORKSPACE_ID")}
    outside = os.environ.get("AIT_ACP_WRITE_PROBE")
    if outside:
        try:
            pathlib.Path(outside).write_text("written")
            pathlib.Path(outside).unlink()
            evidence["writeProbe"] = "written"
        except OSError:
            evidence["writeProbe"] = "denied"
    return evidence


if sys.argv[1:4] == ["api", "--standalone", "session.fork"]:
    # Native 2.2 forks a session before a message through a private standalone server.
    with (root / "api.jsonl").open("a") as output:
        output.write(json.dumps({"argv": sys.argv[1:], "cwd": os.getcwd(), **confinement()}) + "\n")
    fork_scenario = os.environ.get("AIT_ACP_SCENARIO")
    source = sys.argv[sys.argv.index("--param") + 1].removeprefix("sessionID=")
    before = json.loads(sys.argv[sys.argv.index("--data") + 1])["before"]
    source_path = root / "native-fixture.json" if source == "ses_one" else root / (source + ".json")
    value = json.loads(source_path.read_text())
    ids = [row["id"] for row in value["history"]]
    if fork_scenario == "fork-failed" or before not in ids:
        print(json.dumps({"_tag": "MessageNotFoundError", "message": "Message not found: " + before}))
        sys.exit(1)
    kept = value["history"] if fork_scenario == "fork-ignores-before" else value["history"][:ids.index(before)]
    fork = "ses_fork" + str(len(list(root.glob("ses_fork*.json"))) + 1)
    copy = {"seq": value["seq"], "history": [{**row, "id": row["id"] + "_" + fork} for row in kept]}
    (root / (fork + ".json")).write_text(json.dumps(copy))
    print(json.dumps({"data": {"id": fork, "fork": {"sessionID": source, "boundary": {
        "type": "before", "messageID": before}}, "location": {"directory": os.getcwd()},
        "title": "External session (fork #1)"}}))
    sys.exit(0)
assert sys.argv[1:2] == ["acp"], sys.argv
assert len(sys.argv) == 2 or sys.argv[2:4] == ["--hostname", "127.0.0.1"], sys.argv
with (root / "launch.jsonl").open("a") as output:
    output.write(json.dumps({"config": json.loads(os.environ.get("OPENCODE_CONFIG_CONTENT", "{}")),
                             "question": os.environ.get("OPENCODE_ENABLE_QUESTION_TOOL"),
                             **confinement()}) + "\n")
scenario_file = root / "scenario"
scenario = os.environ.get("AIT_ACP_SCENARIO", scenario_file.read_text().strip() if scenario_file.exists() else "normal")
session_id = "ses_one"
model = "local/model"
effort = "default"
mode = "build"
if scenario == "custom-mode":
    mode = "review"
active = None
catalog_changed = False


def session_path(identity):
    return root / "native-fixture.json" if identity == "ses_one" else root / (identity + ".json")


def claim_session():
    # Concurrent discovery, title and agent processes share the root; only one may own ses_one.
    try:
        with session_path("ses_one").open("x"):
            return "ses_one"
    except FileExistsError:
        return "ses_query_" + str(os.getpid())


def state():
    if state_path.exists():
        return json.loads(state_path.read_text())
    return {"seq": 0, "history": []}


def location(identity):
    # Native `session_move` refiles a session under another directory of its project.
    path = session_path(identity)
    return json.loads(path.read_text()).get("directory") if path.exists() else None


def save(value):
    state_path.write_text(json.dumps(value))


def send(value):
    print(json.dumps({"jsonrpc": "2.0", **value}), flush=True)


def reply(identity, value):
    send({"id": identity, "result": value})


def update(value):
    send({"method": "session/update", "params": {"sessionId": "wrong" if scenario == "wrong-session" else session_id, "update": value}})


def options():
    if scenario == "missing-model":
        return [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "local/second",
                 "options": [{"value": "local/second", "name": "Second model"}]}]
    choices = [
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": model,
         "options": [{"value": "local/model", "name": "Local model"}, {"value": "local/second", "name": "Second model"}]},
        {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select", "currentValue": effort,
         "options": [{"value": value, "name": value} for value in ["default", "high"]]},
        {"id": "mode", "name": "Mode", "category": "mode", "type": "select", "currentValue": mode,
         "options": [{"value": value, "name": value} for value in (["review"] if scenario == "custom-mode" else ["build", "plan"])]},
    ]
    if scenario.startswith("changing-catalog") and catalog_changed:
        choices[0]["options"] = [{"value": "local/model", "name": "Renamed model"},
                                 {"value": "local/third", "name": "Third model"}]
        choices[2]["options"] = [{"value": "review", "name": "Review"}]
    if scenario == "fewer-thinking" and model == "local/second":
        choices[1]["options"] = [{"value": "default", "name": "default"}]
        choices[1]["currentValue"] = "default"
    if scenario == "no-thinking" and model == "local/second":
        return [choice for choice in choices if choice["category"] != "thought_level"]
    return choices


def content(row):
    if row["type"] == "compaction":
        update({"sessionUpdate":"session_info_update", "_meta":{"opencode/compaction": {
            "messageId":row["id"], "status":row.get("status", "completed"), "reason":"manual"}}})
    elif row["type"] == "user":
        update({"sessionUpdate": "user_message_chunk", "messageId": row["id"], "content": {"type": "text", "text": row["text"]}})
    else:
        for part in row["content"]:
            if part["type"] == "text":
                update({"sessionUpdate": "agent_message_chunk", "messageId": row["id"], "content": part})
            elif part["type"] == "tool":
                update({"sessionUpdate": "tool_call", "toolCallId": part["id"], "title": part.get("title", "read"), "kind": part.get("kind", "read"), "status": "pending", "rawInput": part.get("input", {"path": "file"})})
                update({"sessionUpdate": "tool_call_update", "toolCallId": part["id"], "status": "completed", "rawOutput": part["output"]})


def complete(stop="end_turn"):
    global active
    value = state()
    if scenario.startswith("stop-") and value["seq"] == 1:
        stop = scenario.removeprefix("stop-")
    if scenario == "auto-compaction" and value["seq"] == 1:
        for index in range(2):
            value["history"].append({"id": "summary" + str(index), "type": "assistant",
                                     "content": [{"type": "text", "text": "Native summary"}]})
            value["history"].append({"id": "continue" + str(index), "type": "user",
                                     "text": "Continue after native automatic compaction"})
    row = {"id": "answer" + str(value["seq"]), "type": "assistant", "content": [{"type": "text", "text": "authoritative answer"}]}
    if scenario == "large-tool":
        row["content"].insert(0, {"type": "tool", "id": "tool" + str(value["seq"]), "output": "x" * 1048576})
    if scenario in ["wrapped-tool", "echo-user-tool"]:
        row["content"].insert(0, {"type": "tool", "id": "tool" + str(value["seq"]), "kind": "execute", "input": {"command": "pwd"}, "output": {"metadata": {"exit": 0}, "output": "/work\n"}})
    value["history"].append(row)
    save(value)
    content(row)
    update({"sessionUpdate": "usage_update", "used": 0 if scenario == "zero-usage" or (
        scenario == "zero-after-usage" and value["seq"] > 1) else 100,
            "size": 32000, "cost": {"amount": 0.02, "currency": "USD"}})
    if scenario == "lost-terminal" and value["seq"] == 1:
        (root / "terminal.lost").touch()
    else:
        reply(active, {"stopReason": stop})
    active = None


if "--port" in sys.argv:
    from opencode_observation import serve
    serve(root, int(sys.argv[sys.argv.index("--port") + 1]), lambda: state_path, lambda: session_id)

for line in sys.stdin:
    message = json.loads(line)
    with log_path.open("a") as output:
        output.write(json.dumps(message) + "\n")
    method = message.get("method")
    identity = message.get("id")
    params = message.get("params", {})
    if method is None:
        if message["id"] == "background-permission":
            if message["result"]["outcome"]["outcome"] == "cancelled":
                (root / "background-cancelled").touch()
                continue
            assert message["result"]["outcome"]["optionId"] == "once"
            from opencode_subagents import finish_background
            finish_background(root, session_id, send)
            continue
        if message["id"] == "unsupported-fixture":
            assert message["error"]["code"] == -32601
        elif message["id"] == "question":
            assert message["result"]["action"] in ["accept", "decline", "cancel"]
            if active is None:
                # A withdrawn callback after its prompt settled must not finish another turn.
                continue
        elif message["id"] == "permission":
            assert message["result"]["outcome"]["outcome"] == "selected"
        complete()
    elif method == "initialize":
        assert params["clientCapabilities"]["elicitation"]["form"] == {}
        if scenario.startswith("subagents"):
            assert params["clientCapabilities"]["_meta"]["opencode/child-session-updates"] is True
        if scenario == "slow-initialize":
            (root / "initialize.entered").touch()
            while not (root / "initialize.release").exists():
                time.sleep(0.01)
        if scenario == "startup-overlap":
            # Reject concurrent schema bootstrap, but release before keeping ACP alive.
            try:
                guard = (root / "startup.lock").open("x")
            except FileExistsError:
                send({"id": identity, "error": {"code": -32603, "message": "database is locked"}})
                continue
            with guard:
                time.sleep(0.1)
            (root / "startup.lock").unlink()
        if scenario == "hung":
            continue
        if scenario == "malformed":
            print("not json", flush=True)
            continue
        capabilities = {"list": {}, "resume": {}, "close": {}}
        if scenario in ["load-only", "slow-load-only"]:
            capabilities.pop("resume")
        if scenario == "no-history":
            capabilities.pop("list")
        if not os.environ.get("AIT_ACP_VERSION", "2.0.25").startswith("1.") and scenario != "no-delete":
            capabilities["delete"] = {}
        reply(identity, {"protocolVersion": 1, "agentCapabilities": {"loadSession": scenario != "no-history",
            "promptCapabilities": {"image": scenario != "no-images"}, "sessionCapabilities": capabilities,
            "mcpCapabilities": {"http": scenario != "no-http-mcp", "sse": False}}})
    elif method in ["session/new", "session/resume", "session/load"]:
        assert pathlib.Path(params["cwd"]).is_absolute()
        # Native 2.2 accepts stdio and HTTP descriptions only; headers are name/value pairs.
        for server in params["mcpServers"]:
            assert server.get("type", "stdio") in ["stdio", "http"], server
            if server.get("type") == "http":
                assert server["url"].startswith("http") and isinstance(server["headers"], list), server
                assert all(set(header) == {"name", "value"} for header in server["headers"]), server
        if scenario == "slow-session" and method == "session/new":
            (root / "session.entered").touch()
            while not (root / "session.release").exists():
                time.sleep(0.01)
        if (scenario == "slow-load" and method == "session/load") or (
            scenario in ["slow-resume", "slow-load-only"] and method in ["session/resume", "session/load"]
        ):
            phase = "load" if scenario == "slow-load" else "reconnect"
            (root / (phase + ".entered")).touch()
            while not (root / (phase + ".release")).exists():
                time.sleep(0.01)
        if method == "session/new":
            session_id = claim_session()
            state_path = session_path(session_id)
            save({"seq": 0, "history": []})
        if method in ["session/load", "session/resume"]:
            session_id = params["sessionId"]
            state_path = session_path(session_id)
            if location(session_id) not in [None, params["cwd"]]:
                send({"id": identity, "error": {"code": -32602, "message":
                    "Invalid params: session %s does not belong to cwd: %s" % (session_id, params["cwd"])}})
                continue
        if method == "session/load":
            if scenario == "cancel-during-replay" and state()["seq"] == 1:
                (root / "replay.entered").touch()
                while not (root / "replay.release").exists():
                    time.sleep(0.01)
            if scenario == "preview-failed":
                send({"id": identity, "error": {"code": -32000, "message": "Fixture replay unavailable"}})
                continue
            if session_id.startswith("ses_child") and (root / "child-load-fails").exists():
                send({"id": identity, "error": {"code": -32000, "message": "Child session unavailable"}})
                continue
            for row in state()["history"]:
                content(row)
        reply(identity, {"sessionId": session_id, "configOptions": options()})
        if scenario == "subagents" and method == "session/load":
            update({"sessionUpdate":"available_commands_update","availableCommands":[]})
        if scenario == "subagents-detach" and method == "session/load" and (root / "prompt-owner").exists() \
                and (root / "prompt-owner").read_text() == str(os.getpid()):
            # OpenCode 2.2 re-attaches the root on load and closes the scope that forwarded
            # background child updates; later child events are never delivered on this process.
            (root / "background-detached").touch()
    elif method == "session/list":
        if scenario == "subagents-list-timeout":
            (root / "list.entered").touch()
            continue
        moved = location("ses_one")
        rows = [] if not (root / "native-fixture.json").exists() or moved not in [None, params.get("cwd", moved)] else [{
            "sessionId": "ses_one", "cwd": moved or params.get("cwd", str(pathlib.Path.cwd())),
            "title": "External session", "updatedAt": "2026-10-09T06:00:00Z"}]
        rows += [{"sessionId": path.stem, "cwd": params.get("cwd", str(pathlib.Path.cwd())),
                  "title": "External session (fork #1)", "updatedAt": "2026-10-09T07:00:00Z"}
                 for path in sorted(root.glob("ses_fork*.json"))]
        reply(identity, {"sessions": rows})
    elif method == "session/set_config_option":
        previous = options()
        if params["configId"] == "model":
            model = params["value"]
            if scenario.startswith("changing-catalog"):
                catalog_changed = True
        elif params["configId"] == "mode":
            mode = params["value"]
        else:
            effort = params["value"]
        if scenario == "changing-catalog-notification":
            update({"sessionUpdate": "config_option_update", "configOptions": options()})
            previous[0]["currentValue"] = model
            reply(identity, {"configOptions": previous})
        elif scenario in ["stale-selection-before", "stale-selection-after", "stale-selection-missing", "stale-selection-wrong"]:
            if scenario == "stale-selection-before":
                update({"sessionUpdate": "config_option_update", "configOptions": options()})
            reply(identity, {"configOptions": previous})
            if scenario == "stale-selection-after":
                update({"sessionUpdate": "config_option_update", "configOptions": options()})
            elif scenario == "stale-selection-wrong":
                send({"method": "session/update", "params": {"sessionId": "wrong", "update": {
                    "sessionUpdate": "config_option_update", "configOptions": options()}}})
        else:
            reply(identity, {"configOptions": options()})
    elif method == "session/prompt":
        assert active is None
        session_id = params["sessionId"]
        state_path = session_path(session_id)
        active = identity
        if params["prompt"] == [{"type": "text", "text": "/compact"}]:
            value = state()
            compact_id = "compact-" + str(value["seq"])
            interrupted = scenario == "compaction-interrupted"
            for status in (("started",) if interrupted else ("started", "completed")):
                update({"sessionUpdate":"session_info_update", "_meta":{"opencode/compaction": {
                    "messageId":compact_id, "status":status, "reason":"manual"}}})
            value["history"].append({"id":compact_id, "type":"compaction",
                                     "status":"failed" if interrupted else "completed"})
            save(value)
            reply(active, {"stopReason": "cancelled" if interrupted else "end_turn",
                           "userMessageId": params["messageId"]})
            active = None
            continue
        value = state()
        value["seq"] += 1
        value["history"].append({"id": "user" + str(value["seq"]), "type": "user", "text": "\n".join(block.get("text", "image") for block in params["prompt"])})
        if params["prompt"] == [{"type": "text", "text": "Move this session"}]:
            value["directory"] = str(root / "worktree")
        save(value)
        if scenario == "echo-user-tool":
            content(value["history"][-1])
        if scenario == "image-error" and any(
            block["type"] == "image" for block in params["prompt"]
        ):
            send({
                "id": active,
                "error": {
                    "code": -32603,
                    "message": "The selected model does not support image input (token=secret-token-value)",
                    "data": {"service": "session", "responseBody": "private diagnostic"},
                },
            })
            active = None
        elif scenario == "model-error" and value["seq"] == 1:
            send({"id": active, "error": {"code": -32603,
                "message": "OpenCode's free tier can only be used from within OpenCode",
                "data": {"service": "session", "errorName": "APIError", "responseBody": "private diagnostic"}}})
            active = None
        elif scenario == "subagents":
            from opencode_subagents import run
            run(root, session_id, send, update, value)
            complete()
        elif scenario == "subagents-idle":
            from opencode_subagents import background
            background(root, session_id, send, value)
            complete()
            if value["seq"] == 1:
                # The live process asks for the background child after the parent prompt settles.
                send({"id":"background-permission", "method":"session/request_permission", "params":{
                    "sessionId":session_id, "toolCall":{"toolCallId":"ses_child:read", "title":"Child read", "rawInput":{"path":"file"}},
                    "options":[{"optionId":"once", "kind":"allow_once", "name":"Allow once"}]}})
        elif scenario == "subagents-detach" and value["seq"] == 1:
            from opencode_subagents import background
            (root / "prompt-owner").write_text(str(os.getpid()))
            background(root, session_id, send, value)
            complete()
        elif scenario == "subagents-detach" and value["seq"] == 2:
            if not (root / "background-detached").exists():
                from opencode_subagents import finish_background
                finish_background(root, session_id, send)
            complete()
        elif scenario == "protocol-controls":
            update({"sessionUpdate": "config_option_update", "configOptions": options()})
            send({"id": "permission", "method": "session/request_permission", "params": {
                "sessionId": session_id,
                "toolCall": {"toolCallId": "shell", "title": "shell", "rawInput": {"command": "pwd"}},
                "options": [{"optionId": "reject", "kind": "reject_once", "name": "Reject"}]}})
            send({"method": "$/cancel_request", "params": {"requestId": "permission"}})
            send({"id": "unsupported-fixture", "method": "fixture/unsupported", "params": {}})
        elif scenario == "question":
            send({"id": "question", "method": "elicitation/create", "params": {"mode": "form", "sessionId": session_id, "toolCallId": "tool-question", "message": "Choose languages",
                "requestedSchema": {"type": "object", "properties": {"language": {"type": "array", "uniqueItems": True, "items": {"anyOf": [{"const": "rust", "title": "Rust, stable"}, {"const": "go", "title": "Go"}]}},
                    "language_custom": {"type": "string"}}, "required": ["language"]}}})
        elif scenario == "permission":
            send({"id": "permission", "method": "session/request_permission", "params": {"sessionId": session_id,
                "toolCall": {"toolCallId": "shell", "title": "shell", "rawInput": {"command": "pwd"}},
                "options": [{"optionId": "once", "kind": "allow_once", "name": "Allow once"}, {"optionId": "always", "kind": "allow_always", "name": "Always allow"}, {"optionId": "reject", "kind": "reject_once", "name": "Reject"}]}})
        elif scenario == "cancel-backpressure":
            for index in range(400):
                update({"sessionUpdate":"agent_message_chunk", "messageId":"answer-live",
                        "content":{"type":"text", "text":str(index) + " "}})
        elif scenario == "waiting" or (scenario == "cancel-ignored" and value["seq"] == 1):
            (root / "waiting-pid").write_text(str(os.getpid()))
            update({"sessionUpdate": "agent_message_chunk", "messageId": "answer-live", "content": {"type": "text", "text": "Working"}})
        elif scenario == "ambiguous":
            sys.exit(0)
        else:
            complete()
    elif method == "session/cancel":
        if active and scenario != "cancel-ignored":
            complete("cancelled")
    elif method == "session/close":
        reply(identity, {})
    elif method == "session/delete":
        session_path(params["sessionId"]).unlink(missing_ok=True)
        reply(identity, {})
    else:
        raise AssertionError(method)
