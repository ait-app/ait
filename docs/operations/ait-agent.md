# AIT Agent

AIT Agent runs inside the Ait daemon. It needs a model endpoint and no additional agent executable.
The separate [Pi provider](pi.md) continues to use the installed Pi CLI.

## Connect a model provider

1. Open **Settings → Providers → AIT Agent → Add model provider** on the workspace host.
2. Select a provider type, give the connection a unique name and enter its API key. You can
   change the base URL for every type. Include the API prefix, such as `/v1`, when required.
   Use HTTPS except for loopback addresses on the daemon host. Changing the address clears the key field.
3. For automatic discovery, **Test connection** fetches the model list. **Save** fetches it again
   and caches the IDs. For manual setup, enter one or more model IDs or deployment names separated
   by commas. Testing sends a short request to the first model and may incur a charge.
4. Repeat for other connections. Create an Agent, select **AIT Agent**, choose your saved provider
   name and then choose a model. Pick one that supports streaming and function calls.
   Model listings can also include models that lack those capabilities.

| Provider type                        | Example base URL                                   | Model selection                                                       |
| ------------------------------------ | -------------------------------------------------- | --------------------------------------------------------------------- |
| OpenAI Chat Completions or Responses | `https://api.openai.com/v1`                        | Automatic or manual                                                   |
| DeepSeek                             | `https://api.deepseek.com`                         | Automatic or manual, using Chat Completions                           |
| Anthropic Messages                   | `https://api.anthropic.com`                        | Automatic or manual                                                   |
| Azure OpenAI Responses               | `https://RESOURCE.openai.azure.com/openai/v1`      | Enter your deployment names                                           |
| Google Gemini                        | `https://generativelanguage.googleapis.com/v1beta` | Automatic or manual                                                   |
| Vertex AI Express                    | `https://aiplatform.googleapis.com/v1`             | Enter model IDs and an Express API key                                |
| Amazon Bedrock ConverseStream        | `https://bedrock-runtime.us-east-1.amazonaws.com`  | Use your region, a Bedrock API key and model or inference profile IDs |

Each host can store up to 64 named connections and 4,096 models in total. Sessions use only
the chosen connection. Two providers can offer the same model ID without sharing keys.
Older connections use OpenAI Chat Completions by default.

Use **Refresh models** on providers that support discovery to update a saved list without
re-entering the key. A failed refresh keeps the previous list. Manually entered models remain
pinned. If a selected model disappears, choose another model to continue its sessions.

The daemon stores API keys in plaintext in `agents/ait-agent/connections.json` under its data
directory. On Unix the file is readable and writable only by the owner. Keep this directory and
its backups private. The client receives the provider type, name, URL, IDs and model information. The host never returns the key.
Use **Edit connection** to change the endpoint or rotate the key. Enter the key again, test the
connection, then save. Failed discovery leaves the previous configuration intact. After a
successful change, reselect the model in sessions using that connection.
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

### Choose a mode

The composer selects the tool policy for the next turn. Existing approvals stay with the turn
that requested them. **Review edits and commands** is the default.

| Mode                      | Create and edit files | Run Bash commands |
| ------------------------- | --------------------- | ----------------- |
| Review edits and commands | Ask each time         | Ask each time     |
| Plan Mode                 | Unavailable           | Unavailable       |
| Auto-edit files           | Automatic             | Ask each time     |
| YOLO                      | Automatic             | Automatic         |

Use **Plan Mode** to ask questions about the project or request an implementation and verification
plan. Older **Read only** sessions continue in Plan Mode with the same tool restrictions.
Switch modes before asking the agent to implement the plan. Review changes to scripts and
configuration before running the project.

**YOLO** skips confirmation for file changes and Bash commands in the current session.
Choose it explicitly in the mode menu. Shift+Tab skips YOLO. New conversations, including
`/new`, `/clear` and forks, use your previous non-YOLO preference or the default.
Only select YOLO for trusted work. A command can read credentials, change files outside the project and access the network
with the host user's permissions. Switching modes does not stop a command already in progress.

### File and command tools

All modes let the model explore the project without prompting. File contents and tool output
can reach the configured endpoint. Use a trusted endpoint and keep sensitive files outside the
project. The file tools require relative paths and reject symlinks, parent traversal, the daemon
data directory, Git metadata and dotenv files. On Windows, components ending in a space or
period and names containing a colon are also rejected. On Unix, backslashes are literal.
File tools require UTF-8 paths. `ls`, `find` and `search_files` skip names that cannot be
passed back to the file tools as UTF-8.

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

If the starting directory cannot be opened, the tool reports an error. When a child directory
cannot be opened or an entry cannot be enumerated, the tool continues and sets `truncated`
to `true`. This flag also indicates that a result or traversal limit was reached.

Other tools are available according to the mode table above.

- `edit_file` replaces one exact, unique `oldText` with `newText`
  or deletes it when `newText` is empty. Each fragment can be up to 32 KiB. Whole-file
  replacement with `text` remains available for files up to 32 KiB. If any part of the file
  changed since the last read, the agent must read it again, even when file edits are approved automatically.
- `write_file` creates a file of up to 32 KiB in an existing directory. It cannot overwrite a file.
  On Unix, new files follow the daemon's umask. Edits preserve the existing file's permissions.
- `bash` shows the command and working directory when requesting approval. It is available on macOS
  and Linux hosts with Bash at `/bin/bash` or `/usr/bin/bash`.

**Every command runs with the host user's permissions.** It can use the network, read
credentials on disk and change files outside the project. The file tool restrictions do not apply
to Bash. Check the entire command, including any scripts it runs, before approving.

Bash starts in the project root without interactive input or startup files. It inherits only
`PATH`, `HOME`, `USER`, `LANG`, `LC_ALL`, `LC_CTYPE` and `TMPDIR` from the daemon.

- Ait omits `SSH_AUTH_SOCK` to avoid granting automatic access to the host's signing agent.
  Git over SSH may fail if authentication requires that agent.
- Proxy URLs can contain credentials. Ait omits `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`,
  `NO_PROXY`, their lowercase forms and `SSL_CERT_FILE`. Package managers that rely on those
  settings may fail to connect, bypass a proxy or reject a private certificate authority.
- Ait does not forward `TERM` or allocate a terminal. Use noninteractive commands.

The model receives the exit code and the last 32 KiB of combined output. Commands time out
after 120 seconds by default.
The model can request a `timeout` of 1–600 seconds. Stopping a turn withdraws pending approvals.
On cancellation, timeout or shell exit, Ait stops the command's process group. A detached process
can outlive the group. Stopping a turn cannot undo changes already made.

Session checkpoints in `agents/ait-agent/sessions/` may contain messages, file contents, commands
and output. After an interruption, inspect the effects before requesting another change. The
daemon never automatically retries an interrupted tool. Start a fresh conversation if the model
runs out of context.

This version supports text prompts and ordinary workspaces. External extensions and image input
are unavailable.
