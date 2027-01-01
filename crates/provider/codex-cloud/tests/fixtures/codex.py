#!/usr/bin/env python3
"""Offline Codex exec peer. Each test owns its launcher and the adjacent transcript."""
import json
import os
from pathlib import Path
import signal
import sys

root = Path(__file__).parent
args = sys.argv[1:]
if args == ["exec", "--help"]:
    help_file = root / "exec-help"
    print(help_file.read_text() if help_file.exists() else "--cloud --env --json --model")
    sys.exit(0)
if args == ["debug", "models"]:
    if Path("models.json").exists():
        print(Path("models.json").read_text())
        sys.exit(0)
    print(json.dumps({"models": [
        {"slug": "default", "display_name": "Other default", "visibility": "list"},
        {"slug": "test-model", "display_name": "Test Model", "visibility": "list",
         "default_reasoning_level": "high", "supported_reasoning_levels": [
             {"effort": "medium"}, {"effort": "high"}, {"effort": "unsupported"}]},
        {"slug": "test-model", "display_name": "Duplicate", "visibility": "list"},
        {"slug": "hidden", "visibility": "hide"},
        {"slug": "--env", "visibility": "list"},
        {"slug": "second-model", "visibility": "list"},
    ]}))
    sys.exit(0)
assert args[0] == "exec" and "--cloud" in args and "--json" in args
assert args[-1] == "-"
text = sys.stdin.read()
with (root / "calls").open("a") as output:
    print(json.dumps({"args": args, "cwd": os.getcwd(), "text": text}), file=output)


def send(kind, **fields):
    print(json.dumps({"type": kind, **fields}), flush=True)


def message(index, phase, body):
    send("item.completed", item={"id": f"item_{index}", "type": "agent_message",
                                 "phase": phase, "text": body})


thread = "d9c823b4-d6be-44e4-8f04-6fbeff1381b3"
if "resume" in args:
    assert args[-2] == thread
    assert "--model" not in args and "--env" not in args
if text == "wait":
    signal.signal(signal.SIGINT, lambda *_: sys.exit(1))
if text == "wrong-thread":
    thread = "acfff489-7f39-4db0-b4c9-cb06c697c64d"
if text == "unsupported-model":
    print("The 'private' model is not supported when using Codex with a ChatGPT account.",
          file=sys.stderr)
    sys.exit(1)
send("thread.started", thread_id=thread)
send("turn.started")
if text == "wait":
    signal.pause()
if text == "approval":
    print("private details: waiting for approval or user input", file=sys.stderr)
    sys.exit(1)
if text == "disconnect":
    sys.exit(0)
if text == "failed":
    send("turn.failed", error={"message": "private server details"})
    sys.exit(1)
if text.startswith("Prepare this multi-repository"):
    message(0, "final_answer", (root / "confirmation").read_text())
else:
    message(0, "commentary", "Working")
    message(1, "final_answer", "Done")
send("turn.completed", usage={"input_tokens": 0, "output_tokens": 0})
if text == "late-error":
    sys.exit(1)
