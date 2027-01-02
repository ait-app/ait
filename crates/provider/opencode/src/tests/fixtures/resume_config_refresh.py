#!/usr/bin/env python3
"""Offline ACP fixture whose parent model catalog refreshes while a child session loads."""
import json
import os
import pathlib
import sys

root = pathlib.Path(os.environ["AIT_ACP_FIXTURE_ROOT"])
if sys.argv[1:] == ["--version"]:
    print("2.0.25")
    sys.exit(0)
assert sys.argv[1:2] == ["acp"], sys.argv
log = root / "requests.jsonl"
catalog = ["local/model"]
current = {"model": "local/model", "mode": "build"}
refreshed = False


def send(value):
    print(json.dumps({"jsonrpc": "2.0", **value}), flush=True)


def options():
    return [
        {
            "id": "model",
            "name": "Model",
            "category": "model",
            "type": "select",
            "currentValue": current["model"],
            "options": [{"value": value, "name": value} for value in catalog],
        },
        {
            "id": "mode",
            "name": "Mode",
            "category": "mode",
            "type": "select",
            "currentValue": current["mode"],
            "options": [{"value": value, "name": value} for value in ["build", "plan"]],
        },
    ]


def session_path(session):
    return root / "native-fixture.json" if session == "ses_one" else root / (session + ".json")


def history(session):
    path = session_path(session)
    return json.loads(path.read_text())["history"] if path.exists() else []


def replay(session):
    for row in history(session):
        if row["type"] == "user":
            update = {
                "sessionUpdate": "user_message_chunk",
                "messageId": row["id"],
                "content": {"type": "text", "text": row["text"]},
            }
            send({"method": "session/update", "params": {"sessionId": session, "update": update}})
        else:
            for part in row["content"]:
                if part["type"] == "text":
                    update = {
                        "sessionUpdate": "agent_message_chunk",
                        "messageId": row["id"],
                        "content": {"type": "text", "text": part["text"]},
                    }
                else:
                    update = {
                        "sessionUpdate": "tool_call",
                        "toolCallId": part["id"],
                        "title": part.get("title", "read"),
                        "kind": part.get("kind", "read"),
                        "status": "pending",
                        "rawInput": part.get("input", {"path": "file"}),
                    }
                    send(
                        {
                            "method": "session/update",
                            "params": {"sessionId": session, "update": update},
                        }
                    )
                    update = {
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": part["id"],
                        "status": "completed",
                        "rawOutput": part["output"],
                    }
                send({"method": "session/update", "params": {"sessionId": session, "update": update}})


for line in sys.stdin:
    message = json.loads(line)
    with log.open("a") as output:
        output.write(json.dumps(message) + "\n")
    method = message.get("method")
    identity = message.get("id")
    params = message.get("params", {})
    if method is None:
        continue
    if method == "initialize":
        send(
            {
                "id": identity,
                "result": {
                    "protocolVersion": 1,
                    "agentCapabilities": {
                        "loadSession": True,
                        "promptCapabilities": {"image": True},
                        "sessionCapabilities": {"list": {}, "close": {}, "delete": {}},
                        "mcpCapabilities": {"http": True, "sse": False},
                    },
                },
            }
        )
    elif method == "session/load":
        session = params["sessionId"]
        if session == "ses_child" and not refreshed:
            refreshed = True
            catalog.append("local/second")
            send(
                {
                    "method": "session/update",
                    "params": {
                        "sessionId": "ses_one",
                        "update": {
                            "sessionUpdate": "config_option_update",
                            "configOptions": options(),
                        },
                    },
                }
            )
        replay(session)
        send(
            {
                "id": identity,
                "result": {"sessionId": session, "configOptions": options()},
            }
        )
    elif method == "session/set_config_option":
        config = params["configId"]
        if config in current:
            current[config] = params["value"]
        send({"id": identity, "result": {"configOptions": options()}})
    elif method == "session/close":
        send({"id": identity, "result": {}})
    elif method == "session/delete":
        session_path(params["sessionId"]).unlink(missing_ok=True)
        send({"id": identity, "result": {}})
    else:
        raise AssertionError(method)
