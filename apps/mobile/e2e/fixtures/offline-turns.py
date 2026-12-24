#!/usr/bin/env python3
"""Browser scenarios for the offline Codex app-server. Only the test launcher uses this file."""
import hashlib
from itertools import cycle, repeat
import json
import os
from pathlib import Path
import re
import runpy
import threading


DURATIONS = {
    "e2e-fast-stream": 0,
    "review-default-settings": 0,
    "ten-second-stream": 10,
    "one-minute-stream": 60,
    "five-minute-stream": 300,
    "thirty-minute-stream": 1800,
    "bursty-stream": 30,
    "max-only-thinking-stream": 10,
}


class BrowserTurns:
    def __init__(self):
        # Keep all peer traffic and session files in the worker-owned temporary bin.
        # Writing them to cwd dirties the Git status under test.
        key = hashlib.sha256(bytes(Path.cwd())).hexdigest()
        self.store = Path(__file__).parent / key
        self.store.mkdir(exist_ok=True)
        config = Path.cwd() / ".git" / "offline-turn.json"
        self.options = json.loads(config.read_text()) if config.is_file() else {}
        self.model = None

    def models(self):
        if os.environ.get("AIT_E2E_SHORT_MODELS") == "1":
            return
        for model in DURATIONS:
            efforts = ["max"] if model == "max-only-thinking-stream" else ["low", "medium", "high", "max"]
            if model == "one-minute-stream":
                efforts = []
            yield {"id": model, "model": model, "displayName": model.replace("-", " ").capitalize(),
                   "description": "Offline stream", "isDefault": False, "hidden": False,
                   "supportedReasoningEfforts": [{"reasoningEffort": level} for level in efforts],
                   "defaultReasoningEffort": efforts[-1] if efforts else None}

    def select_model(self, params, saved):
        self.model = params.get("model") or saved
        return self.model

    def streaming(self):
        return bool(DURATIONS.get(self.model))

    def echo_before_response(self, content):
        return any(item.get("text") == "Emit synthetic user message before accepting turn."
                   for item in content)

    def acknowledge(self, prompt, thread, turn, items, emit):
        if prompt == "Withhold synthetic user message until interrupted.":
            return False
        if prompt == "Emit 205 assistant messages before synthetic user message.":
            for index in range(205):
                item = {"type": "agentMessage", "id": f"{turn}-intro-{index}",
                        "text": f"Earlier answer {index}"}
                items.append(item)
                emit({"method": "item/completed",
                      "params": {"threadId": thread, "turnId": turn, "item": item}})
        delay = re.search(r"Delay synthetic user message by (\d+)ms", prompt)
        if delay:
            threading.Event().wait(int(delay[1]) / 1000)

        return True

    def turn(self, prompt, thread, turn, items, emit, complete, current):
        if self.model not in DURATIONS:
            return False

        def event(method, **params):
            emit({"method": method, "params": {"threadId": thread, "turnId": turn, **params}})

        def stream(chunks, interval, suffix=""):
            # Cadence is part of the simulated provider response. Interrupts and steering
            # still travel over stdio while this producer is sending deltas.
            cadence = cycle(interval) if isinstance(interval, list) else repeat(interval)

            def produce():
                response = ""
                for delta, delay in zip(chunks, cadence):
                    if current() != turn:
                        return
                    response += delta
                    event("item/agentMessage/delta", itemId=turn + "-assistant", delta=delta)
                    if delay:
                        threading.Event().wait(delay)
                if suffix:
                    event("item/agentMessage/delta", itemId=turn + "-assistant", delta=suffix)
                complete(turn, response + suffix, "")
            threading.Thread(target=produce, daemon=True).start()

        def command(index, read):
            filename = f"src/reader{index}.ts"
            tool = {"type": "commandExecution", "id": f"{turn}-cmd-{index}",
                    "command": f"cat {filename}" if read else "git status --short",
                    "cwd": str(Path.cwd()), "status": "inProgress"}
            if read:
                tool["commandActions"] = [{"type": "read", "command": tool["command"],
                                           "path": filename, "name": filename}]
            event("item/started", item=tool)
            tool.update(status="completed", exitCode=0, aggregatedOutput="Offline result")
            items.append(tool)
            event("item/completed", item=tool)

        if prompt.startswith("Emit synthetic questions"):
            def ask(key, header, question, *options):
                return {"id": key, "header": header, "question": question,
                        "options": [{"label": label, "description": label} for label in options]}
            if "free-write" in prompt:
                questions = [
                    ask("repo", "Repository", "What is the GitHub private repo URL to push to?"),
                    ask("message", "Commit", "What should the first commit message be?"),
                ]
            else:
                questions = [
                    ask("surface", "Surface", "Which surface should this apply to?", "App", "API"),
                    ask("rollout", "Rollout", "Which rollout should we use?", "Behind feature flag", "Everyone"),
                    ask("success", "Success", "What success criteria should we use?"),
                ]
            emit({"id": turn + "-questions", "method": "item/tool/requestUserInput", "params": {
                "threadId": thread, "turnId": turn, "itemId": turn + "-input", "questions": questions}})
        elif prompt == "Emit synthetic plan approval.":
            event("turn/plan/updated", plan=[
                {"step": 'Test (c) and --name="my repo"', "status": "pending"},
                {"step": "Verify ---buzz", "status": "pending"},
            ])
            complete(turn, "Plan ready", "")
        elif prompt == "Emit 205 assistant messages before synthetic user message.":
            complete(turn, "Finished", "")
        elif "mockAssistantResponse" in self.options:
            complete(turn, self.options["mockAssistantResponse"], "")
        elif "mockStreamingAssistantResponse" in self.options:
            text = self.options["mockStreamingAssistantResponse"]
            stream((text[i:i+4] for i in range(0, len(text), 4)),
                   self.options["mockStreamingAssistantIntervalMs"] / 1000)
        elif match := re.search(r"emit (\d+) (coalesced )?agent stream updates?", prompt):
            pieces = [f"Step {i+1}. The offline provider is walking through the requested changes.\n\n"
                      for i in range(int(match[1]))]
            if match[2]:
                complete(turn, "stress-update-0" if len(pieces) == 1 else "".join(pieces), "")
            else:
                stream(pieces, 0)
        elif match := re.search(r"emit (\d+) byte large diff agent stream update", prompt):
            header = ("diff --git a/assets.txt b/assets.txt\n"
                      "--- a/assets.txt\n+++ b/assets.txt\n"
                      "@@ -1 +1 @@\n-previous\n+")
            patch = header + "a" * (int(match[1]) - len(header) - 1) + "\n"
            event("turn/diff/updated", diff=patch)
            complete(turn, f"```diff\n{patch}```", "")
        elif prompt.startswith("Emit settled assistant image Markdown: "):
            complete(turn, prompt.split(": ", 1)[1], "")
        elif DURATIONS[self.model]:
            if "scroll button hit area" in prompt:
                preface = {"type":"agentMessage", "id":turn + "-intro",
                           "text": "Inspecting the scrollable timeline. " * 72}
                items.append(preface)
                event("item/completed", item=preface)
            command(1, True)
            command(2, False)
            if self.model == "bursty-stream":
                # Four bursts per second, with short token runs and longer
                # idle gaps. Keep this on the same asynchronous transport as
                # the other models so cancellation can interrupt any burst.
                gaps = [0.02, 0.02, 0.02, 0.02, 0.02, 0.15]
                bursts = DURATIONS[self.model] * 4
                def burst_chunks():
                    for i in range(bursts):
                        yield from (f"Step {i+1}. ", "I am ", "checking ", "the ", "next ", "change. ")
                stream(burst_chunks(), gaps, "\n\n(end of synthetic stream)")
                return True
            interval = 0.1
            def chunks():
                yield "## Cycle 1\n\n"
                if "scroll anchor behavior" in prompt:
                    yield "I will check where the auto-scroll logic actually lives. "
                for i in range(round(DURATIONS[self.model] / interval)):
                    if i == 75 and "scroll anchor behavior" in prompt:
                        yield "Here the first useful step is to read the relevant files. "
                    yield f"Step {i+1}. Now I have a clearer picture. I am walking through the changes. "
            stream(chunks(), interval, "\n\n(end of synthetic stream)")
        else:
            complete(turn, prompt)
        return True


runpy.run_path(str(Path(__file__).with_name("codex_app_server.py")),
               init_globals={"fixture": BrowserTurns()})
