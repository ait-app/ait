#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

if (process.argv.includes("--version")) {
  console.log("1.2.0");
  process.exit(0);
}
const catalog = fileURLToPath(import.meta.url) + ".models";
const lines = readline.createInterface({ input: process.stdin });
const sessionArg = process.argv.indexOf("--session-id");
const sessionId = sessionArg < 0 ? "pi-discovery" : process.argv[sessionArg + 1];
let model = { provider: "e2e", id: "pi-profile-model", name: "Pi profile model" };
let thinkingLevel = "medium";

for await (const line of lines) {
  const command = JSON.parse(line);
  let data = {};
  if (command.type === "get_available_models") {
    data = {
      models: existsSync(catalog)
        ? JSON.parse(readFileSync(catalog, "utf8"))
        : [
            {
              provider: "e2e",
              id: "pi-profile-model",
              name: "Pi profile model",
            },
          ],
    };
  } else if (command.type === "set_model") {
    model = { provider: command.provider, id: command.modelId, name: command.modelId };
    data = model;
  } else if (command.type === "set_thinking_level") {
    thinkingLevel = command.level;
  } else if (command.type === "prompt") {
    process.stdout.write(JSON.stringify({ type: "agent_start" }) + "\n");
    data = { disposition: "started" };
  } else if (command.type === "get_state") {
    data = {
      sessionId,
      model,
      thinkingLevel,
      isStreaming: false,
      isCompacting: false,
      messageCount: 0,
      pendingMessageCount: 0,
    };
  }

  process.stdout.write(
    `${JSON.stringify({
      id: command.id,
      type: "response",
      command: command.type,
      success: true,
      data,
    })}\n`,
  );
  if (command.type === "prompt") {
    process.stdout.write(JSON.stringify({ type: "agent_end", messages: [] }) + "\n");
    process.stdout.write(JSON.stringify({ type: "agent_settled", aborted: false }) + "\n");
  }
}
