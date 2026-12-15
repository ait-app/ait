# AIT Agent

AIT Agent runs inside the Ait daemon. It needs a model endpoint and no additional agent executable.
The separate [Pi provider](pi.md) continues to use the installed Pi CLI.

## Connect a model provider

1. Open **Settings → Providers → AIT Agent → Add model provider** on the workspace host.
2. Enter a unique provider name, a base URL such as `https://api.openai.com/v1` and the API key.
   HTTP is allowed only for loopback addresses on the daemon host.
3. **Test connection** and **Save** each request `GET <baseUrl>/models` using the key.
   **Save** caches the returned model IDs on the host. Testing alone saves nothing.
4. Create an Agent, select **AIT Agent** and choose a model under your provider name.
   Select a Chat Completions model that supports streaming and function calls. A model listing
   can include models without those capabilities.

Use **Refresh models** to update a saved provider without re-entering its key. A failed refresh
keeps the previous list. Ait reads the cached list when you open the picker. If a model is removed
from the list, choose another model to continue its sessions.

If your provider does not offer `/models`, choose **Enter model ID manually**. In manual mode
**Test connection** sends a short chat request which may incur a charge. Existing single-model
connections remain usable. Refreshing one adds the discovered models and keeps its original model.

The daemon stores API keys in plaintext in `agents/ait-agent/connections.json` under its data
directory. On Unix the file is readable and writable only by the owner. Keep this directory and
its backups private. The client receives only connection names, IDs, URLs and model names.
To rotate a key, add a new connection, switch existing Agents to it and remove the old one.
Removing a connection does not interrupt a request already in flight.

If a chat or summary request fails, Ait shows a fixed explanation for recognized errors.
For authentication failures, check the connection's API key. For exhausted quota or credits,
check the provider's usage and billing. For rate limits, wait before retrying. If the context
limit is exceeded, shorten the message, send `/compact` or start a new conversation.

## Choose a thinking level

For a supported model, use **Thinking** beside the model picker. **Default** lets the endpoint
choose how much to reason. **Off** explicitly disables reasoning and appears only when the
model supports that choice. Higher levels can take longer and use more tokens.

Ait looks up the model ID and endpoint in Pi's bundled catalog for both discovered and manually
entered models. If the available levels are unknown or ambiguous, Ait hides the picker. A proxy
may support fewer levels than the catalog lists. Choose **Default** if it rejects a level.

Changes take effect on the next message. All tool calls in the current turn keep the original
level. Switching models in the composer keeps a compatible level and clears an incompatible one.

## Manage conversation context

Ait summarizes earlier turns as the conversation approaches the model's context limit. You can
also send `/compact` after at least two user messages in the active context. The latest exchange
stays in context and the full conversation remains in history. A summary can omit details, so
repeat any critical constraints when needed.

Each summary uses the selected model with its default thinking level and no tools. It counts
toward the 32 model requests allowed per turn and may incur a charge.

## Workspace access

Choose **Local** or, in a Git project, **New worktree** when creating a workspace for AIT Agent.
AIT Agent runs inside the daemon, so **Sandboxed worktree** and **Read-only** workspace
isolation are unavailable. If you previously selected either, choose a location explicitly.
This leaves the saved isolation setting for other providers intact. Existing isolated workspaces
reject AIT Agent sessions. The agent's **Read only** tool mode remains available in ordinary
workspaces.

At the start of each turn, Ait reads `AGENTS.md` from the workspace root and includes its
project conventions in the prompt sent to the model. Changes take effect on the next turn.
Ait skips links, unreadable files and non-text files. The prompt includes up to 32 KiB of
guidance, less for small context windows. Parent and nested directories are not scanned.
Project instructions cannot grant approval or change the selected access mode.

Both modes let the model explore the project without prompting. File contents and tool output
can reach the configured endpoint. Use a trusted endpoint and keep sensitive files outside the
project. The file tools require relative paths and reject symlinks, parent traversal, the daemon
data directory, Git metadata and dotenv files.

- `ls` lists a single directory, including dotfiles. Directories end in `/`. The default limit is 500.
- `find` matches names such as `*.rs` or paths such as `src/**/*.rs`. The default limit is 1,000.
  It skips recursion into `node_modules` and `target`. It does not apply `.gitignore` rules.
- Both accept an optional `path` (default `.`) and `limit` (1–5,000). Results are sorted relative
  to that directory. Each call visits at most 5,000 entries and returns up to 32 KiB of names.
- `read_file` reads UTF-8 files up to 8 MiB in pages of up to 32 KiB. The optional `offset`
  starts at line 1 and `limit` counts lines. Continue at `nextOffset` and, for a line that spans
  pages, pass `nextColumn` as the one-based character `column`. Every page reports a revision
  for the entire file.
- `search_files` looks for a literal string in UTF-8 files up to 8 MiB each. It skips hidden
  entries, `node_modules` and `target`. A search visits up to 5,000 entries, scans up to 128 MiB
  and returns at most 50 matches.

**Read only** exposes just these four tools. **Review edits and commands** also lets the model
request one-time approval for each of the following operations.

- `edit_file` shows the proposed change. It replaces one exact, unique `oldText` with `newText`
  or deletes it when `newText` is empty. Each fragment can be up to 32 KiB. Whole-file
  replacement with `text` remains available for files up to 32 KiB. If any part of the file
  changes while approval is pending, the agent must read the file again.
- `write_file` creates a file of up to 32 KiB in an existing directory. It cannot overwrite a file.
- `bash` shows the command and working directory before running it. It is available on macOS
  and Linux hosts with Bash at `/bin/bash` or `/usr/bin/bash`.

**An approved command runs with the host user's permissions.** It can use the network, read
credentials on disk and change files outside the project. The file tool restrictions do not apply
to Bash. Check the entire command, including any scripts it runs, before approving.

Bash starts in the project root without interactive input or startup files. It inherits only
basic path, home, user, locale and temporary directory settings. The model receives the exit
code and the last 32 KiB of combined output. Commands time out after 120 seconds by default.
The model can request a `timeout` of 1–600 seconds. Stopping a turn withdraws pending approvals.
On cancellation, timeout or shell exit, Ait stops the command's process group. A detached process
can outlive the group. Stopping a turn cannot undo changes already made.

Session checkpoints in `agents/ait-agent/sessions/` may contain messages, file contents, commands
and output. After an interruption, inspect the effects before requesting another change. The
daemon never automatically retries an interrupted tool. Start a fresh conversation if the model
runs out of context.

This version supports text prompts and ordinary workspaces. External extensions and image input
are unavailable.
