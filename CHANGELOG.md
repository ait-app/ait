# Ait changelog

## Unreleased

- **MiniMax Code** plan reviews now show the plan you are asked to approve, above the Approve choice
  and the field for feedback. Before, Ait showed only the question. This needs MiniMax Code 0.9.3
  or newer, which sends the plan with the review. Update the Host daemon to use it.
- The Host daemon does less work while agents reply. In a local test with eight agents streaming
  at once, it wrote about half as much to disk and used about 30% less CPU. Update the Host
  daemon to use it.
- Fixed **Codex** rejecting the first message after a permission mode change. Update the Host daemon
  to get the fix.
- **DeepSeek Harness** agents in Agent Mode (the `ptc` preset) no longer hang when a command inside
  their program needs your approval. Ait now shows the request with the command it is about. Update
  the Host daemon to use it.
- Keep reviews and CI logs tied to the selected PR revision. Send feedback to the linked
  workspace using your queue preference. Automatic fixes wait for an idle agent and keep their
  per-PR limit across notification history changes.
- Run the usual agent, bot and worktree cleanup when automatically archiving a merged PR.
- Read Actions logs for jobs beyond the first 100 in a run and honor rate limits on CLI reads.
  Return to linked PRs from issue references and jump from an issue’s comment count to the discussion.
- Create a workspace from a GitHub pull request even when Git uses a local mirror or
  the checkout was cloned with only the default branch.
- Keep new workspaces in progress while the first agent starts and retry checkout status
  after restoring an archived worktree. Detect uncommitted changes to setup commands.
- Codex commands such as `/goal clear` now finish sending and remain visible after reload.
- Fix an Android freeze that could leave the sidebar unresponsive in long conversations.
  Reduce stutter when scrolling or switching chats during background sync.
- Keep generated links out of copied inline code and reduce cache writes during long replies.
- Reuse connections when loading GitHub.com pull requests, issues and check logs. The host uses your
  existing GitHub CLI sign-in and falls back to the CLI if it cannot connect directly.
  Forks with several remotes follow the CLI’s repository selection even without a configured default.
  Slow credential rotation only sends the waiting request to the CLI.
- Prefetch the first GitHub commits page, keep short hashes monospaced and return to the previous discussion from a reference. Slow repeated failures of the optional event listener.
- Open same-repository PR and Issue references in Ait and link commit hashes in GitHub discussions.
- Preserve concurrent GitHub edits, request reviews from collaborators and reconnect PR event streams.
- Keep GitHub reviews in place on resize, distinguish pending data from empty results and reuse completed Actions logs.
- Interleave GitHub activity and grouped changes with PR discussions and reviews.
- Browse PR commits by date with per-commit checks, copyable SHAs and cursor pagination.
- Pick reviewers, assignees and colored labels in searchable GitHub sidebar menus.
- Show PR creation time, commit counts, branch owners and author roles on GitHub reviews.
- Share GitHub event streams between open reviews and background PR follow-up. Opening a fourth PR
  keeps the other listeners running. Polling covers missed events, subscription limits and older gh versions.
- Prefetch GitHub reviews and file changes within a bounded queue and a GraphQL quota budget.
- Open the saved GitHub list and recent discussions in one host read while the host refreshes them.
  Stale snapshots are read-only.
- Review and confirm GitHub merges from Tasks or a workspace. Choose an allowed merge method,
  edit the commit message, or update a behind branch. A changed head requires a fresh review.
- Open a GitHub pull request in its workspace to review the conversation, inspect failing
  checks and compare committed files side by side or in one column. Expand hidden lines or
  a review thread’s original patch, rerun failed jobs, or select feedback and logs to preview
  before sending them to an agent. Update the Host daemon to use the new view.
- In **Tasks → GitHub**, filter open issues and pull requests by project, attach an item to a chat
  or use it to start a worktree. Choose whether to assign the issue to yourself and include a
  closing reference when opening a pull request.
- Post comments, reply to threads, submit a review and mark files as viewed from the PR page.
  **Host settings** shows GitHub usage and lets you opt into PR notifications, local CI repairs
  and automatic archive after merge. Cancel a pending archive in the sidebar.
- Fixed an `ait.json` saved with a UTF-8 byte order mark, as Notepad and some other Windows
  editors do, being reported as invalid: setup commands and scripts were not read and the project
  settings page could not open the file. Update the Host daemon to use it.
- Fixed `aitd` refusing to start with "data directory must not be empty" when
  `AIT_SERVER_DATA_DIR` is set but blank, as an unfilled line in a service file leaves it. A blank
  value now means the default directory, and a blank `HOME` is reported as unavailable instead
  of putting the data under the directory `aitd` was started from.
- Fixed the Ait tools `terminal_create` and `terminal_list` rejecting a relative `cwd` such as
  `packages/web` with "Invalid terminal parameters". An agent's relative directory now resolves
  against the directory that agent runs in. Update the Host daemon to use it.
- Fixed the Ait schedule and heartbeat tools rejecting durations given in days. `every` and
  `expiresIn` now accept `d`, alone or combined as in `5d` and `1d12h`. Update the Host daemon to
  use it.
- Fixed an installed provider being reported as not installed or unsupported when the Host
  briefly runs out of open files, processes or memory while starting it. The failure now says
  that the Host ran out of resources and that the provider is installed, and **Pi** is no longer
  listed as unavailable after such a failed version check. Update the Host daemon to use it.
- Fixed **Antigravity** usage disappearing from the usage page and the composer when one quota
  bucket is used beyond 100%. Such a bucket now shows as fully used and the other windows stay
  visible. Update the Host daemon to use it.
- Fixed native sub-agents, such as Codex sub-agents, staying shown as running for good, and
  keeping their workspace marked as running, after the Host daemon crashed or was killed while
  they worked. On the next start they are shown as ended with an unknown result. Update the Host
  daemon to use it.
- Fixed the "compacting" indicator of a **Claude Code** conversation spinning for good when the
  start and the end of the compaction were loaded on different pages of the chat history. This
  applies to compactions that run after the update. Update the Host daemon to use it.
- Fixed background sub-agents of some providers, such as **Oh My Pi**, staying shown as running,
  and keeping their workspace marked as running, after you rewind the conversation that started
  them. Rewinding stops them, and they now show as canceled. Update the Host daemon to use it.

## 0.4.5 - 2027-01-02

- No user-visible changes since 0.4.4. This release only updates version numbers, lockfiles and
  the committed iOS native metadata; the source is identical to 0.4.4.

## 0.4.4 - 2027-01-01

- **ACP providers (Antigravity, MiniMax Code, DeepSeek Harness ACP mode, and OpenCode)** now
  close and reap idle native ACP child processes (`session/close`) once a session is completely
  idle (no active turn, queued input, pending approvals/questions, running `IsDaemon: true`
  daemons, or active background subagents), while keeping the Agent registered as `idle` and
  transparently reconnecting to the same native conversation (`session/resume` or `session/load`)
  on the next message. This prevents idle `agy acp` and other ACP processes from staying resident
  and blocking account switching or upgrades. Update the Host daemon to use it.

## 0.4.3 - 2026-12-31

- **LayerFS** workspaces now save their files at both ends of every turn and when an agent asks for
  approval. Expand a turn's changed files in the conversation to **rewind files to this turn** or
  **fork the workspace from this turn**. A rewind replaces all files of the workspace, including
  ignored ones, and leaves Git commits and the conversation alone; it needs idle agents and closed
  terminals. A fork opens a new workspace on its own branch. Update the Host daemon and clients to
  use it.
- Projects outside Git can now have isolated workspaces. When a Linux or macOS Host uses
  **LayerFS** for Git worktrees, **New workspace** offers **Isolated copy** and **Sandboxed copy**
  for a plain folder: agents work on a copy-on-write copy, and the sandboxed one keeps them from
  writing to the original. **Apply changes to original folder** in the workspace menu writes the
  changes back. If a file also changed in the original folder, nothing is written until you review
  the list and confirm. Archiving deletes only the copy, and asks first because changes that were
  not applied are lost. The MCP tool `workspace_create` accepts these folders too. Update the Host
  daemon and clients to use it.
- **LayerFS worktrees** now automatically share build and dependency caches across worktrees of the
  same repository. Once a workspace finishes compiling and becomes idle—with no active Agent turn,
  running script, setup, or foreground terminal command—the Host updates the repository's shared
  cache in the background so new worktrees start with pre-warmed builds right away while keeping
  their source files clean, with no extra settings or manual steps required. Update the Host daemon
  to use it.
- **Workspace storage**: when workspaces share deduplicated storage, Host Settings → Storage now
  opens with a summary of their logical size, actual disk usage, savings and reclaimable space,
  with **Compact & reclaim space** (`workspace.storage.compact.request`) and **Health check**
  (`workspace.storage.doctor.request`). A workspace in shared storage says that archiving it alone
  does not free its full size at once, and is measured without walking its files. Linux hosts also
  spend less on polling the Git status of such workspaces while they are clean and unchanged.
  Update the Host daemon and clients to use it.
- Updated the composer background tasks pill to show natural localized counts (for example,
  `1 task waiting` / `等待 1 个后台任务` and `1 background task` / `1 个后台任务`) instead of
  parenthesized numbers like `Waiting (1)` or `等待后台任务（1）`, matching the sibling track
  pills. Update clients to use it.

## 0.4.2 - 2026-12-30

- **Claude Code** approval requests now show why Claude Code asked. When one of its safety checks
  asks although the session bypasses permissions, for example for an `rm` it cannot analyze, the
  card says that the check still needs your approval in that mode. Update the Host daemon and
  clients to use it.
- **Git worktrees** in the Host settings is now a choice of Git, LayerFS and cow instead of a text
  field for the subcommand. **LayerFS** is new, on Linux and macOS. Ait includes the `git-layerfs`
  library for this, so a Host only needs the official `layerfs` CLI (2.0.1+) on `PATH`, not the
  `git layerfs` command. Ait isolates its LayerFS stores under the managed worktrees directory,
  shares a clean base per repository, guards mounts across both Linux FUSE and macOS loopback NFS,
  remounts worktrees on daemon startup, periodically checkpoints live worktrees and compacts idle
  stores, and continues to unmount existing LayerFS worktrees safely even if you switch back to Git.
  A LayerFS that hangs does not keep the daemon from starting, and removing a worktree stops,
  keeping its files, when it cannot be unmounted. Update the Host daemon and clients to use it.
- Improved native **Antigravity (`agy`)** integration for background tasks, rich mid-turn steering,
  and cancellation. Mid-turn steering now supports text attachments, inline images, and image-only
  prompts over the local harness—including waking an AGY session that is waiting on a `schedule`
  timer or background command without pressing `Esc`. Active background tasks and waiting states
  are projected to the composer pill and running turn footer, daemon `schedule` tasks
  (`IsDaemon: true`) detach cleanly across turns, and clean `session/cancel` completions reuse the
  existing ACP connection while displaying interrupted tools with neutral `canceled` status instead
  of errors. Update the Host daemon and clients to use it.

- Fixed **Antigravity** showing `agent_io` or `provider session failed` when AGY 1.6.4 is signed
  out. Creating or restoring an Agent, switching its model, sending a queued message, the model
  list and the usage page now say that the provider is signed out on this Host and needs a
  sign-in with its CLI. Custom clients receive the new error code `provider_sign_in_required`.
  Update the Host daemon to use it.
- Fixed **Antigravity** showing every MCP call as `Call mcp tool` with only the server name. Tool
  cards now name the tool that ran, such as an Ait agent prompt or status check, and show its own
  arguments. Calls recorded before the update keep the old card until the Agent is reloaded, and
  calls inside native subagents keep it. Update the Host daemon to use it.

## 0.4.1 - 2026-12-29

- Fixed **Antigravity** mid-turn steering stalling in the queue while a command is still running,
  and stopped the steer send button from turning disabled mid-turn. Ait now captures the active
  turn's ACP `userConfig` from AGY's streamed or paged steps while `executorMetadatas` is not yet
  written, preserves cached live `supportsSteer` capabilities across mid-turn usage and telemetry
  updates, and creates a missing `~/.gemini/antigravity-cli/log` directory before binding the
  local harness. Update the Host daemon to use it.

- Fixed **Claude Code** conversation and file rewind failing with `AgentIo` when reverting a
  mid-turn follow-up message (whether absorbed by Claude Code or cancelled before absorption) or
  when a prior tool call was interrupted. Absorbed mid-turn prompts now replay with their message
  ID, newly submitted prompts record a bounded rewind anchor until confirmed, and rejected rewind
  targets report `InvalidMessage` instead of `AgentIo`. Update the Host daemon to use it.

## 0.4.0 - 2026-12-27

- **Before upgrading**, stop Ait and back up your Host data directory. If you are coming from
  an older release, start 0.3.30 once with that same directory. Open each workspace notepad
  whose contents still live in `.ait-notebook.md` so 0.3.30 can import it. Shut down cleanly,
  then upgrade your clients before your Hosts. Version 0.4.0 no longer imports those files,
  rewrites stored Agent labels, reads bare arrays in `agents.json`, or removes hidden Agents
  from the v1 multi-Bot store. If startup fails with `invalid Agent runtime registry`,
  keep the original file and check whether it is still a bare array before retrying the upgrade.
- **Move project automation to `ait.json`** in each project and checkout. Save the settings
  with 0.3.30 or rename `paseo.json` before upgrading. If both files exist, merge any settings
  you want to keep into `ait.json`. Ait only reads, protects and copies the new file.
- **OpenCode requires 2.x from 2.0.25 onward.** Follow the
  [OpenCode installation guide](https://opencode.ai/docs/) and check `opencode --version`
  on the Host. For CLI-managed credentials, sign in with `opencode auth login`. Quota checks
  now use the CLI's credential export and no longer read `auth.json` directly.
- Update MCP prompts, scripts and allowlists, then refresh `tools/list`. Use `agent_create`
  for `create_agent` and `agent_archive` for `kill_agent`. Pass `title` to `agent_update`,
  `scheduleId` or `heartbeatId` to target the corresponding resource, and `modeId` to
  `schedule_update`. The Host no longer translates old names or arguments.
- Update bookmarks for Sessions and Open Project to `/sessions` and `/open-project`.
  The old `/h/<serverId>/sessions` and `/h/<serverId>/open-project` redirects have been removed.
- For custom clients, use `publication.*` or `/api/device/authorization` for machine
  authorization, and the desktop bridge for editors. The old Relay control API and daemon
  editor stubs have been removed. Daemon status no longer includes the empty `relay` field.
  Send `focusedTerminalId` as `null` when no terminal is focused.
  Pass `workspaceId` or let the Host resolve `cwd` when calling `createTerminal`. The SDK now
  rejects the obsolete `agentId` option before sending a command.
- Workspace responses use `isManagedWorktree`. Use `git` or `non_git` for projects and
  `local_checkout`, `worktree` or `directory` for workspaces. Supply `workspaceDirectory`
  explicitly and include both `worktreeRoot` and `mainRepoRoot` in checkout summaries,
  using `null` when a root is unavailable. For worktree creation, put the initial prompt and
  attachments in `firstAgentContext`. Archive requests use `scope` and `workspaceId`. The Host
  decides whether to remove a managed checkout from its remaining active references.

- **DeepSeek Harness** agents no longer mix up replies after a background subagent finishes.
  DeepSeek Harness then starts a turn of its own to handle the result, and a message you sent
  during that turn was marked finished or failed with that turn's outcome, which also shifted
  every later reply by one. That follow-up turn now appears in the conversation as it runs, and
  its approval requests reach you. If it fails or you stop it while your message is still
  waiting, your message is withdrawn and marked failed or cancelled; send it again to run it.
  Update the Host daemon to use it.

- You can now choose a model for a new **CodexCloud** agent before sending the first message.
  Update the Host daemon to see the models listed by its Codex CLI, or keep **Cloud default** to
  let Cloud choose. Existing Cloud threads keep their original model.

- Fixed a client validation error that could prevent **CodexCloud** agents from opening after
  creation. Existing drafts and threads can still be resumed.

## 0.3.30 - 2026-12-27

- Long Antigravity conversations (whose full trajectory exceeds 16 MiB) no longer lose mid-turn
  steering, subagent controls, or live orchestration updates after reconnecting. Ait now skips
  oversized initial stream snapshot frames in constant memory instead of dropping the harness
  stream, and reads execution metadata through AGY's paginated
  `GetCascadeTrajectoryExecutorMetadatas` RPC (falling back to `GetCascadeTrajectory` on older
  AGY builds). Update the Host daemon to use it.

- Antigravity agents in Full Access (and other non-default modes) no longer fall back to asking
  for tool approval or drop session HTTP MCP servers after you send a mid-turn follow-up message.
  Ait now forwards the active turn's ACP `cascadeConfig` when steering through the local harness
  (and when guiding native subagents), and keeps the message queued if that configuration is not
  yet available. Update the Host daemon to use it.

## 0.3.29 - 2026-12-26

- New Claude Code agents now start at the effort Claude Code itself would use, such as medium on
  Opus 5.6 and Sonnet 5.6. Ait used to preselect the lowest level, low, for a model you had not
  used before. The effort Ait remembers for a model you have already used stays as it is, so if
  that is low and you did not mean it, pick another once. Update the Host daemon to use it.

- **MiniMax Code** agents now warn you when an MCP server from the workspace's `.mcp.json` is
  waiting for approval. MiniMax Code 0.9.0 and newer do not connect these servers until you
  approve them on the Host, and ask again for each new worktree and after each change, but gave
  no sign of it in Ait: the agent simply lacked the tools. Review the file, run
  `mcode mcp approve <name>` in the workspace directory, then send another message. MCP servers
  you configure in Ait need no approval. An agent in a sandboxed or read-only workspace cannot
  approve servers itself. Update the Host daemon to use it.

- Ait no longer opens a Google sign-in page in your browser while it refreshes Antigravity
  quota in the background. This happened when the Antigravity CLI (agy) could not renew its
  login in time, for example during a network interruption, and repeated on every retry. Ait
  now reads the quota with a command that never asks you to sign in, so the usage card shows
  the last known quota until the login works again. Quota needs agy 1.5.22 or newer. Update
  the Host daemon to use it.

- You can now change which projects a super workspace holds. The workspace's **Settings** tab
  lists them under **Projects**. **Add project** creates a worktree of another Git project in the
  workspace folder, on the workspace's branch, and runs that project's `worktree.setup`. Removing
  a project runs its `worktree.teardown` and deletes its worktree folder, including uncommitted
  changes; the branch stays in the repository, and adding the project again continues on it.
  Update the Host daemon to add or remove projects.

- **Super Workspaces** is no longer listed as one of your projects. It appears in the sidebar only
  while a super workspace exists, and it is gone from **Settings → Host → Projects**. It used to
  stay in both places after the last super workspace was archived.

- Choose **CodexCloud** for a new Agent to run tasks on Codex Cloud using the current GitHub
  repository or a saved environment ID. In a super workspace, Ait asks Cloud to prepare all
  registered repositories before submitting your first task. Local changes are not uploaded.

- Scrolling to the top of a long conversation now loads one page of earlier messages and keeps
  your place. When the loaded part began in the middle of a group of tool calls, the desktop and
  web apps used to jump to the top of each new page and keep loading until the whole
  conversation was loaded.

- DeepSeek Harness is found again when only its current desktop app is installed: Ait now starts
  the `dsh` command that the app provides. Installing, updating or moving DeepSeek Harness takes
  effect when you refresh the provider, without restarting the Host daemon. When it cannot be
  used, the error lists where Ait looked and what was wrong there, or names the installed version
  and whether Ait supports it. Update the Host daemon to use it.

- A Provider you install while the daemon is running now appears in the model picker of every
  workspace once you refresh it in **Settings → Host → Providers**. Workspaces that were opened
  before the installation used to leave it out until the daemon restarted. Update the Host
  daemon to use it.

- In a workspace created as a worktree, the Git button and the pull request panel now follow
  what the sidebar shows without a manual refresh: a new pull request, a changed check result,
  a merge, or changes made in a terminal. They used to keep what they showed when the
  workspace was opened. The Host daemon needs no update.

## 0.3.28 - 2026-12-25

- In **Settings → Host → Providers → DeepSeek Harness**, choose `dsh`, `npx @deepseek-ai/dsh`,
  or enter a custom launch command. Saving refreshes the model list and leaves running
  sessions alone. Clear the command to restore automatic discovery. Update the Host daemon
  to use this setting.

- DeepSeek Harness conversations that already have messages reopen again with DeepSeek Harness
  0.2.1 and later. Reopening one used to fail and left an empty session behind in DeepSeek
  Harness each time. Update the Host daemon to use it.

- Conversations with DeepSeek Harness 0.4.0, now in alpha, show their history, and sessions
  started outside Ait can be previewed and imported. Update the Host daemon to use it.

- A prompt no longer appears below its own replies when you send it, switch to another
  workspace, and return after the session has produced a long response. It used to stay at the
  bottom until you scrolled up far enough to load earlier messages.

- Antigravity: when a hook makes AGY ask for approval before one of its questions, the question
  now replaces an approval you have not answered, instead of leaving both cards open. This needs
  AGY 1.6.4 or newer; earlier releases can wait forever at that point. Update the Host daemon
  to use it.

## 0.3.27 - 2026-12-24

- DeepSeek Harness 0.3.0 works again. Its models could not be listed, so conversations did not
  start or reopen. Automatic titles and other generated text, which did not work with 0.2.2
  either, are back as well. Update the Host daemon to use it.

- Claude Code's **Fast mode** switch now appears for every model that Claude Code offers it on,
  such as Fable 5.2 and Opus 5.5, and **Off** is listed as a thinking level only where Claude
  Code accepts it. Update the Host daemon to use it.

- On GitLab, a workspace shows its merge request when the branch was pushed under another
  name, such as `git push -u origin HEAD:fix/login`. The sidebar and the PR panel used to look
  for a merge request from the local branch name only and showed none. Now they also look at
  the remote branch the local one tracks, unless that is the default branch. On CNB this
  already worked, except with Git settings such as `push.default=upstream`; it works with
  those too now. On both, an open merge request from the local branch name is shown in
  preference to one from the tracked branch. Update the Host daemon to use it.

- On mobile and in narrow panes, the quota limit banner above the composer now stacks its
  summary above the action row instead of squeezing the provider title into narrow lines beside
  the resume controls. The custom-time editor stacks the same way on narrow widths.

- On desktop and web, a sent message that holds a wide table no longer grows past the
  conversation, where its left side was cut off. The message stays as wide as the conversation
  and the table scrolls sideways inside it. This was most visible in **Agent notice** messages,
  which quote another agent's final reply.

- **Run now** on a schedule no longer shows a timeout error when the agent works for more than a
  minute. It returns as soon as the run starts, and the schedule's details show the progress and
  result. Update the Host daemon to use it.

- With Antigravity CLI 1.6, a message sent while the agent works reaches the running turn again
  instead of waiting for it to end. `/btw`, Orchestrator phases and controls for Antigravity
  subagents work again too. Update the Host daemon and reopen the session to use it.

- With Git's `diff.suppressBlankEmpty` turned on, a workspace diff no longer drops blank
  unchanged lines, so its line numbers and syntax colors match the file again.

- Discarding changes removes untracked files again when Git is configured with
  `status.showUntrackedFiles=no`. Before, those files stayed in the workspace.

- With Git's `log.showRoot` turned off, the first commit of a repository shows its files and
  their diffs in the commit history instead of an empty file list.

- On macOS, the change counts of a workspace in the sidebar no longer stay out of date for up
  to five minutes when a file changes while the counts are being read. They follow within a
  few seconds.

- A workspace with a conversation that waits for a permission answer keeps showing that it
  needs input when a newer conversation in the same workspace starts running. The newer one
  used to hide it until the Host's next workspace update.

- The sidebar's label filter keeps a label that only an offline or still-loading Host defines.
  It used to drop that label as soon as another Host had loaded its labels. A label is removed
  from the filter once every Host has loaded its labels and none of them has it.

- An agent that calls the MCP tool `provider_model_list` without `cwd` gets the models of its
  own directory, as `provider_usage_get` already did, instead of those of the Host's default
  directory. Update the Host daemon to use it.

- The Host daemon keeps working after the directory it was started from is deleted. It now
  runs from its data directory; before, Provider commands could fail to start until the daemon
  was restarted. A Provider usage query without a directory now reads the data directory
  instead of the start directory. Update the Host daemon to use it.

- Switching an agent to a model that does not offer its current thinking level no longer fails
  when the request names only the model, as older apps and the MCP tool `agent_update` do. The
  agent uses the new model's default level; a level the new model offers is kept as before.
  Update the Host daemon to use it.

- Creating an agent, sending it a message or reopening it no longer fails with OpenCode,
  DeepSeek Harness, MiniMax Code or Antigravity when the thinking level it carries is one the
  selected model does not offer, for example a level remembered from another model. The agent
  runs at the model's own level instead. Update the Host daemon to use it.

- When a Codex `UserPromptSubmit` hook blocks or stops a prompt, the turn now fails and shows
  the hook's reason. Before, it ended as a completed turn with no reply, so a schedule or
  another agent waiting for the result saw an empty success. Update the Host daemon to use it.

- On Linux, signing in no longer silently forgets your credentials under window managers such
  as Hyprland, Sway and i3, where Chromium cannot pick a keyring on its own. Ait now looks for
  a running Secret Service at startup and stores credentials with it. When credentials cannot be
  saved at all, the log and the online service panel say so, instead of signing you out on the
  next start with no explanation.

- Switching workspaces and tabs, opening Settings and the command palette, and typing while an
  agent is streaming are faster, most visibly in large workspaces with hundreds of agents. The
  interface and the protocol are unchanged.

- An agent's live abilities, such as steering a turn that is still running, no longer disappear
  when the agent is opened or listed from a host that does not own its session, when its
  workspace is synced, or when the app restores it from its cache. Before, agents that declare
  those abilities at runtime lost them and the app showed no control. Update the Host daemon to
  use it.

## 0.3.26 - 2026-12-23

- An automatic switch between the dark and light system themes no longer rebuilds open panels on
  desktop and web: chats and files keep their scroll position, and the command palette keeps what
  you typed. A switch that happens while the window is hidden no longer leaves dark blocks and
  white text on the light interface.

- A file edit is saved when its editor closes before autosave has run, instead of being lost.

- In the light theme, project icon letters, host names and workspace labels use their light
  colors, and terminal text printed in white or pale colors is readable.

- On desktop and tablets, choosing a different model that offers several thinking levels no
  longer closes the model picker. The model is applied at once, the **Thinking** row switches
  to that model's levels, and the picker closes when you choose a level or click the one already
  selected. Click outside or press Esc to keep the level the model came with. A model with one
  level or none still closes the picker as before.

- **Host settings → Storage** shows how much disk space each workspace's folder takes. Click
  **Calculate** and the Host measures every workspace in the background, then lists them
  largest first. Archive a workspace from its row, or select several and archive them
  together; the page first tells you which folders are deleted and how much space that frees.
  Workspaces on your own checkout or folder are listed too, marked as keeping their files when
  archived. Update the Host daemon to use it.

- Links to a pull request or issue in the workspace's repository now show its state in front of
  the link text: draft, ready, merged or closed for pull requests, open or closed for issues.
  This works whatever the link's text says, so `[PR #12](…)` gets the icon and the hover card
  just like a bare URL, and the card no longer waits for the Git panel to have been opened.
  Update the Host daemon to tell drafts from ready pull requests.

- You can now send pictures to a workspace Bot. Attach, paste or drop them in the Bot tab, with
  or without text, and the Bot also receives pictures sent to it on Telegram, Feishu, Lark and
  QQ. A message can carry up to 8 pictures of 10 MiB each. When the Bot's model cannot take
  pictures, the Bot gets each picture's file path on the Host instead and can hand it to an
  agent it starts. Feishu and Lark apps need the `im:message:readonly` permission to download
  pictures. Update the Host daemon to use this; once a Bot has received a picture, an older
  daemon can no longer load that Bot's history.

## 0.3.25 - 2026-12-22

- Agents in a sandboxed Workspace can no longer read the Host's daemon data directory:
  `local-api.token`, Bot and Hub credentials and timeline databases are hidden. Managed
  worktrees, uploaded files, provider images and notepads stay readable. Restart running
  Agents after upgrading the Host daemon.
- Hover over or click the context indicator in a chat or on the desktop status bar to see
  token usage and cache reads and writes for the current session, plus generation speed
  and response times for the current or last turn. On mobile, tap the context ring.
  Update the Host daemon for details. Available metrics depend on the provider.

- When a tool needs approval during a scheduled run, Ait now explains why the run stopped
  in the agent's conversation. The message stays visible after you reopen the conversation.

- **New workspace** has a new type, **Super workspace**, for work that spans repositories. Pick
  several Git projects and Ait creates one workspace folder holding a worktree of each project,
  all on a new branch with the same name. Each project's `worktree.setup` and
  `worktree.teardown` from its `ait.json` run in its own worktree. Super workspaces are listed
  above your other projects. Archiving one removes all of its worktrees from disk; the branches
  stay in each repository. The Host daemon must be updated as well.

- Self-contained Codex visualizations now appear directly in replies. Use their controls in
  the conversation or open them full screen to zoom in. Your selections stay in place when
  you switch views. If Ait cannot load a preview, it shows a file link.

- On Linux, Agents in sandboxed and read-only workspaces could stop mid-turn when the Host
  reclaimed an idle worker thread. Update the Host daemon to get the fix.

- Large diffs in **Changes** load much faster, and a diff too large to send at once no longer
  turns into an empty "too large" message: the largest files show only their names and line
  counts while every other file keeps its content. While Changes stays open, files that did
  not change since the last refresh are no longer read and highlighted again.

- In **Host settings → Workspaces**, you can replace `git worktree` with a compatible Git
  subcommand such as `git cow`. Enter just `cow`. Ait keeps all arguments unchanged.

- After an app update restarts the built-in daemon on the new version, **Settings › About**,
  the Host page and the sidebar version list show the daemon's new version, and features the
  new daemon adds appear without restarting Ait again. They kept the old version until the
  next restart, which made the daemon look as if it had not been updated.

## 0.3.24 - 2026-12-20

- **Oh My Pi** turns that stop producing output now fail after ten minutes instead of
  staying running forever. Extension requests Ait cannot show are cancelled so they no
  longer leave the turn waiting.
- Select text in a conversation and right-click it to **Quote** it. The passage is attached to
  your next message, beside what you have typed, and the agent receives it marked as a quote.
  Desktop and web only.
- **New workspace** now checks the selected project's directory before listing isolation
  levels. A directory that is not a Git repository, or a repository whose current branch has
  no commits yet, offers only **Local** and **Read-only**; a directory that became a
  repository after it was added offers the worktree levels without a restart.

- Codex web searches now list the pages they found under the search row, with title
  and link, instead of showing only the query. Older transcripts keep their saved
  output.
- Host settings no longer show **Enable terminal agent hooks**. The switch installed no hooks
  and had no effect; existing `config.json` files with `enableTerminalAgentHooks` still load.

- **MiniMax Code** can now steer a running turn with a text message. If the installed
  `mcode` lacks native steering, Ait queues the message until the turn finishes.

## 0.3.23 - 2026-12-20

- Refreshing a PR updates Workspace badges and PR panels across clients connected to the
  same Host. Badges also show drafts and identify checks that need manual action.

- The Host daemon no longer fails to start with `Bot initialization failed` after a workspace
  Bot was woken by a notification in a Feishu or Lark chat. Stored Bot data needs no change.

## 0.3.22 - 2026-12-19

- You can merge a PR from the Git menu or PR panel while you have uncommitted changes.
  Those changes stay local, and the main Git button still offers **Commit**.

## 0.3.21 - 2026-12-18

- Ait now renews active Authing sign-ins on supported services. Desktop, mobile and web
  clients keep their existing Hub connection when the login is renewed.

- New shares start with the Viewer role. Choose Submitter to receive tasks or Collaborator to
  work together. Hosts can set access rules and share an individual conversation for viewing.
  Account settings show registered devices and let you revoke another device.

- Usage history hides rows with zero tokens and excludes those model rows from the totals.

- **MiniMax Code** now shows subscription usage and reset times in Settings and live agent
  details. Plans without a five-hour limit show the weekly allowance. Update the Host daemon
  and use the npm installation of `mcode`.

- Completed turns in Git workspaces show the net file changes, including edits made by
  scripts and changes committed during the turn. Open a file to review the recorded diff.
  Upgrade the Host daemon to record changes for new turns.

## 0.3.20 - 2026-12-17

- Ait's `agent_wait` MCP tool can now wait up to 10 minutes per call. The default is still 30
  seconds. For a full 10-minute wait, set `timeoutMs` to `600000` and allow at least 630 seconds
  in your MCP client. Upgrade the Host daemon on both ends for cross-host waits.

- Claude Code processes that Ait starts briefly, to list models or MCP servers, write a summary or
  rewind files, now get up to two seconds to exit before they are killed. Killing one while it
  renewed its sign-in could sign you out of Claude Code.
- New workspace Bots start with an empty **Agents the Bot can start** list. Add each model,
  reasoning level, permission mode and session options together. Changing permission levels
  keeps your list. Upgrade both the Host and the client to use this feature. Existing provider
  grants stay in effect until you clear them or save the first configuration.

- **Merge PR** stays available when the base branch advances and GitHub still allows the
  merge. The Git menu uses the target repository's merge methods and checks that your branch
  is in sync with its remote.
- The PR tab now labels drafts. Mark a draft ready for review, merge with the method selected
  in the Git menu, or close the request from the sidebar. Upgrade the Host daemon to use
  these actions.
- Stopping a Codex agent that does not react no longer leaves it refusing new messages: press
  Stop again after a couple of seconds and Ait ends the stuck Codex process, then continues the
  same conversation with your next message. A Codex agent can be reloaded before its first
  message. Archived Codex agents keep their thinking level after their history loads. Codex
  `sleep` steps appear in the timeline, and a failed Codex command shows its exit code.
- An agent that waits on another agent is now told when that agent is deleted, instead of
  waiting for a result that never comes.
- An agent is no longer told that an agent it started has finished while that agent is itself
  still waiting on agents of its own. It is told when that agent finishes for good.
- A reply is no longer split in two when a notice or plugin item is recorded while it streams;
  a reply recorded after the upgrade shows as one message once the conversation reloads.
- Retrying a plain agent creation (no initial prompt, new worktree, model preset or
  auto-archive) that a daemon restart interrupted now returns the agent that was already saved
  instead of failing.
- Each agent now connects to Ait's built-in tools with a credential of its own. It works only
  while that agent's session is open and only acts as that agent, so one agent can no longer
  call the tools as another agent. The Host daemon must be upgraded for this to take effect.

## 0.3.19 - 2026-12-16

- A workspace Bot's **Prompt and configure agents** permission now has three levels: **Off**,
  **Only agents the Bot started** and **All agents**. New Bots start with only the agents they
  started, so a Bot no longer prompts or reconfigures agents you started yourself; existing Bots
  keep reaching every agent until you change the setting. Reading, stopping and archiving are
  unaffected. The Host daemon must be upgraded for the narrower scope to be enforced.

## 0.3.18 - 2026-12-16

- Set up AIT Agent under Settings → Providers. Save named connections to OpenAI, DeepSeek,
  Anthropic, Azure OpenAI, Google Gemini, Vertex AI Express or Amazon Bedrock. Choose a
  provider and model in chat. Ait can fetch the model list where supported, or you can
  enter a model ID or deployment name manually.
  List directories, find files by glob and search their contents without installing another
  coding agent. Review each file change and host Bash command, or choose Read only to disable both.
  Choose a thinking level on supported models. AIT Agent summarizes older turns automatically
  as context fills up, or you can use `/compact` to summarize them sooner.
  It loads project rules from the workspace root's `AGENTS.md`, reads large files in pages
  and shows individual edits for approval. Model errors distinguish authentication failures,
  exhausted credit, rate limits and context limits.
- Existing Claude Code, Oh My Pi, DeepSeek Harness and OpenCode agents can accept messages
  without waiting for the full conversation to render. Older messages load as you scroll.
  Pi can reopen a renamed session file even when its history exceeds the import limit.
- Sent messages and session previews now show Markdown headings, lists, tables and code
  blocks in your prompts. **Copy message** keeps the original Markdown.
- Chat now renders inline formulas written with `\(...\)` and display equations written
  with `\[...\]` in both prompts and replies. Code examples stay literal.
- Existing Codex agents can resume and accept messages while their history loads. Older messages
  load as you scroll, including conversations over 32 MiB. The host upgrades the timeline database
  to version 9. Earlier hosts cannot open the upgraded database.
- Open **Workspace settings** from the workspace menu or the new tab menu to check isolation,
  sharing and permissions. Set up and manage the workspace Bot on the same page, below permissions.
  The Bot tab is available only while the workspace Bot is enabled. Turning it off pauses
  the Bot and closes the tab. Turn it back on to continue the conversation.
- Antigravity can leave a server or file watcher running after it replies. Ait now keeps the
  session open for commands AGY explicitly starts as daemons and shows later exit results on
  the original tool card. Ordinary commands still need a final result. Update the Host daemon
  to get this fix.
- **Merge PR** is now available for an otherwise mergeable pull request when you pushed
  without setting an upstream and your branch matches the same-named remote branch.
- Making a terminal shorter no longer loses the prompt and the latest output. The daemon kept
  the top rows of the old screen and dropped the bottom ones, so a window, tab or device that
  redrew the terminal after the resize showed old output without the prompt. Rows that no longer
  fit above the cursor now scroll into history, as in other terminals. The Host daemon must be
  upgraded.

## 0.3.17 - 2026-12-15

- After **Restart to update**, the desktop app reconnects to its running local daemon reliably.
  The check that takes the daemon over could time out while the daemon refreshed its provider
  list, which left the local host disconnected until you restarted the daemon or the app. The app
  now waits for that check and retries it in the background, and the daemon answers status
  requests without waiting for the refresh. The daemon half takes effect from the update after
  this one, because the daemon that answers the check is the one already running.
- A terminal open in two windows or on two devices now redraws correctly in the other one after
  one of them resizes it. The desktop and web terminal showed the resized screen on its own old
  grid, which cut off the right edge and top rows and drew later output in the wrong place.
- The host **System prompt** setting now reaches agents. It was saved but never sent to any
  agent. The text follows an agent's own system prompt, or stands alone when the agent has none,
  on Claude Code, Codex, OpenCode, Oh My Pi and MiniMax Code; Pi, DeepSeek Harness and Antigravity
  take no system prompt and start without it. A change applies from an agent's next start, not to
  a session that is already running. The Host daemon must be upgraded.

- The comparison menu in the Changes panel has a new **All** item. It shows everything the
  workspace changed against its base branch, committed or not, including new files that are not
  tracked yet; on a checked-out branch that is what the sidebar's line counts measure. The panel
  still opens on **Uncommitted** or **Committed** as before. The Host daemon must be upgraded
  for **All** to appear.

## 0.3.16 - 2026-12-14

- The experimental **Workspace Manager** tab is gone, and its features are now part of the Bot.
  Turn on **Create workspaces** in the Bot's permissions to let it start separate or parallel work
  in a new worktree workspace of the same project and run agents there. The Bot also asks before
  destructive or outward-facing steps you did not ask for. Bot permissions are grouped under
  Agents, Workspaces and Automation, with separate switches for creating and managing agents. A
  saved Workspace Manager tab reopens as the Bot tab, and managers you already started show up as
  ordinary agents that you can archive. The Host daemon must be upgraded for the new switches.

- **Restart to update** on macOS installs the update the first time. The restart could be
  requested while the app was still checking the downloaded update once more, and the app then
  reopened a minute later on the old version.
- People sharing a workspace or project through Hub can now mark conversations read independently.
  Other people's agents and terminals show as read-only. When the daemon reconnects to a running
  terminal host, each guest can resume their own terminals through the original share.
- You can select Persistent on Codex models that offer it, switch reasoning levels between
  turns, and reopen conversations that used Persistent. The agent shows the reasoning level
  reported by Codex.
- Codex diagnostics recognize Google Cloud Vertex AI accounts. On Codex CLI 0.177 and later,
  opening a thread allows time for Codex to load project instructions on slow filesystems.

## 0.3.15 - 2026-12-13

- A desktop workspace tab with a short title, such as Changes or Diff, is as wide as its title
  needs and no wider. The 96-pixel minimum now applies only to tabs whose titles are cut short
  to fit, so a crowded row holds more tabs before it has to scroll.

- When a subscription limit interrupts a task, you can schedule the same conversation to
  continue once two minutes after the reported reset or at a time you choose. The host runs
  it even with the client closed. Continuing manually cancels the reservation. The entry
  disappears from Schedules when the run ends, and the conversation keeps the messages.

- Pinned usage in the desktop status bar shows the quota period, such as `5h` or `1w`.
  Click a quota and go to Usage → Display to choose percentages, progress bars, or both.
  The default Auto mode hides the bars when space is tight.

- The Changes panel shows the base branch next to the current branch, as `current → base`, each
  with its own selector. Choose the base branch there: the Base branch row is gone from the Git
  menu, which still shows both branches in its summary. A long branch name is cut short before the
  base branch is.

- Every action in the Git menu is one line. An action that cannot run is dimmed instead of
  carrying a second line with the reason: hover it, or press it, to see why. Reset workspace says
  what it does when you hover it.

- Switching branches says what is really in the way. A branch that another worktree has checked
  out, a merge that stopped on conflicts, or a submodule that was moved, added or removed is reported
  as such instead of asking you to stash changes first, which could not help. Edited files inside
  a submodule no longer block a switch. When a switch still fails after stashing, the changes
  just stashed are put back.

- The branch pickers in the Changes panel search the whole repository as you type, so a branch
  beyond the first 200 can be found, and a search for `origin/name` finds `name`.

## 0.3.14 - 2026-12-12

- Desktop workspace tabs shrink to fit the pane down to 96 pixels each. When the row fills up,
  use the mouse wheel or the arrows at either end to scroll horizontally. Each arrow dims when
  you reach its end of the row.

- Choosing Restart to update on desktop no longer leaves Ait open but cut off from the online
  service. When the update never began installing, the app stayed open with its account session
  already closed: hosts reached through the online service showed as offline, and signing in again
  did not help until Ait was quit by hand. Ait now relaunches without the update when the restart
  has not begun after 60 seconds, and installs the update on a later attempt. Updater errors are
  written to `main.log`.

- Pressing a file in the card under a reply that lists the files the turn changed opens its diff
  in a new tab instead of splitting the workspace. It opens on the side only when Settings →
  Layout → Open location sends diffs there.

- The card under a reply that lists the files the turn changed leaves out a file the turn added
  and then removed again, with `rm`, `unlink` or a patch that deletes it. A reply whose only files
  were such scratch files shows no card. A file that was there before the turn and was removed by
  it is still listed, and so is a removed file when the command is too involved to read for
  certain (a script with `if` or a loop, a glob, a variable).

## 0.3.13 - 2026-12-11

- The message box shows every URL in full. On desktop and in the browser a link longer than 64
  characters was shown as its two ends with `…` between them, which hid the middle and left it
  out of reach of the caret. Now each character is on screen and is edited like any other text.
  A URL is drawn in the theme's accent colour, on the tinted chip it already had, so it still reads
  as one link; the Zinc theme, whose accent is the colour of its text, draws it in blue. Undo and
  redo in the message box are the browser's own again. Your sent messages are unchanged: a long
  link in one still shows its two ends.

- Desktop workspace panes no longer have the tab-count button at the right of the tab bar, nor
  its list for searching, switching and closing tabs, which 0.3.12 added. Tabs are switched from
  the tab bar as before. The phone layout's tab switcher is unchanged.

## 0.3.12 - 2026-12-09

- Opening a file outside the workspace from a reply’s changed-files card shows the edits recorded
  in that turn instead of the current file. The diff still works after a temporary file is deleted.

- CNB (cnb.cool and self-hosted instances) is now a supported forge next to GitHub and GitLab.
  Ait reads a repository's pull requests, issues, comments, reviews, checks and build details
  through the `cnb` CLI you are already signed in to on the host (`cnb login`, or
  `cnb login --host <host>` for a self-hosted instance), creates and merges pull requests, and
  checks a pull request out into a new workspace. Auto-merge is not offered, because CNB has no
  API for it; a pipeline `git:auto-merge` step is the way to merge automatically.

- The card under a reply that lists the files the turn changed now counts lines the way the expanded
  diff does. A file written twice counts once, a file created and then edited keeps its added line
  count instead of showing deletions, and the same file reached by a relative and an absolute path
  is one row. An edit's counts follow a real line diff, ignore the "output truncated" marker line,
  and fall back to the old and new text when the reported diff has no changed line. Before, the card
  could double a file's lines, overcount edits that moved lines, count the truncation marker as a
  line and list one file twice, and old "Multiple files" entries showed up as a file.

- The card under a reply that lists the files the turn changed now includes the files that DeepSeek
  harness and MiniMax Code agents write, edit, patch or delete, with their added and removed line
  counts. DeepSeek harness `write`, `edit`, `apply_patch` and `str_replace_editor` calls, and
  MiniMax Code edit, delete and move tools, are shown as file changes, one row per file for a
  multi-file patch. Before, both providers' file tools were shown as generic tool calls, so a turn
  that only edited files showed no card at all.

- Oh My Pi file changes now show every file in the card under a reply that lists the files the
  turn changed. An edit of several files lists each file with its own added and removed lines, an
  edit with several changes counts all of them while it runs, and a new file that is later edited
  is listed once. Writes to `local://` files, archive entries and database rows are no longer
  listed as changed workspace files. Before, a multi-file edit showed one row named after its
  first file, only the first change of an edit was counted, and a written file appeared twice once
  it was edited.

- The card under a reply that lists the files the turn changed now shows every file an OpenCode
  patch changed. A patch that touched several files used to show only the first one, a patch that
  added a file showed +0 -0, and the line counts of an edit could be off when unchanged lines sat
  between the changes. Ait now lists one row per file and takes the counts from OpenCode's own
  diff of each file. A large file write or patch no longer drops out of the card, and a relative
  path is shown under its full location.

- Antigravity file edits now show their changed lines in the card under a reply that lists the
  files the turn changed, and in the edit card. Before, every file Antigravity edited was listed
  as "+0 -0" because the edit card dropped the replaced text; it now uses the old and new text
  from the edit itself, with one block per replacement when a single call changes several places
  in a file. Large edits and writes also stay in the card now, with long text cut and marked as
  truncated. Before, a file edit or write with more than 32 KiB of arguments became a generic card
  without a path and was missing from that card.

- Claude Code file edits now show exact line counts in the card under a reply that lists the
  files the turn changed. Ait now reads the patch Claude Code reports for each Edit and Write, so
  edits with unchanged lines in between, replace-all edits and edits larger than 32 KiB count the
  lines that really changed (up to 96 KiB of diff), and a Write that overwrites an existing file
  shows as an edit with its real additions and removals. Before, the counts were guessed from the
  old and new text, and an overwrite showed every line as added.

- Codex file changes now show the right counts in the card under a reply that lists the files
  the turn changed. A new file is marked Added and counts all its lines as added, a deleted file
  counts all its lines as removed, and a renamed file is listed under its new name. Before, new
  and deleted files showed +0 -0 or invented removed lines, a new file was marked Edited, and a
  rename was listed under the old name.

- Desktop workspace panes now have a tab-count button at the right of the tab bar. Open it to
  search and switch tabs without scrolling the horizontal strip. A row shows × while the mouse is
  on it or the keyboard highlights it, and the close-tab shortcut (⌘W or Ctrl+W in the desktop
  app) closes the highlighted row's tab; both leave the list open on the same row.

- Pi chats no longer fail with `IdempotencyConflict` when a streamed reasoning summary ends
  with a separator that Pi omits from the final message.

- Task overview no longer repeats its title and running count above the board. The search field
  stays on the left of the desktop toolbar and its three action buttons stay on the right.

- The per-provider "Suggest a follow-up prompt" switch now shows in Settings → host → Providers →
  Claude Code / Codex. 0.3.11 added it but hid it on every Ait host, because it showed only on
  hosts that offer the provider editor for adding models, which Ait hosts do not. It now shows
  once the host's settings have loaded. After a host update it also shows straight away, not only
  once the host has checked the provider again: provider details saved by the previous version
  now carry what the new version supports.

- Agents that wait on each other no longer wake each other for nothing. When two agents each
  wait for the other, or several wait in a ring, Ait now tells only the result of the agent that
  stopped last and holds the other notices until the ring is broken, for at most five minutes.
  Before, the notices went out in no particular order, so an agent could be woken just to learn
  that the other one had stopped to wait for it, and then missed the result it was waiting for.

- An agent that prompted another one is still told the result when its message ran as a later
  turn. If the message had to wait behind the other agent's current turn, reading that agent's
  state in the meantime could cancel the notice. The notice now waits until the queued message
  has run.

- A queued message is no longer lost when the agent's session fails to start. If the provider is
  briefly unavailable or the session start times out, the message stays in the queue and Ait
  tries again up to five times over about 30 seconds before it reports the failure. A start that
  the provider refuses outright still fails at once, and a message that may already have reached
  the provider is never sent twice.

- A Codex chat no longer lets one endless line of Codex output use up the Host's memory. Ait read
  each line Codex printed in full, however long it was. A line longer than 256 MiB now fails that
  chat alone, and other chats keep running. Ordinary large replies, such as a long conversation
  with many pictures, are well under that size and load as before.
- Connecting to a host over the network now uses less bandwidth: large messages such as file
  contents, diffs and timeline pages are compressed. On a direct connection (a LAN, Tailscale or
  another direct address) this happens when the client's platform supports it; in local
  measurements, file reads, directory listings and diffs took 74–92% fewer bytes on the wire.
  Through the online service, the desktop app and the web client receive the same data compressed
  once the service supports it; the mobile apps do not yet. Connections to a host on the same
  machine are unchanged.

- On desktop, a group of tool calls in the "Summary" tool call display is one line again that says
  what the calls did, such as "Edited 2 files, ran 3 commands, and read 1 file". Expanding it shows
  each call the way the "Full detail" display does. 0.3.11 had replaced that line with a bordered
  card headed by a step count, with one short row per call. The card under a reply that lists the
  files the turn changed is not affected.

- On desktop, the new workspace screen sits lower in a window too short to centre it with room to
  spare, so the model menu that opens above the message box stays inside the window. 0.3.11 listed
  recent sessions under the box, which pushed the box up and the menu past the top edge. In a tall
  window the screen is still centred.

- The desktop model menu is tall enough to show a short list of models without scrolling. Its
  height did not count the Thinking row that 0.3.11 added at its bottom, so a provider with three
  models showed about one of them. Where the window has no room for the whole menu, the menu now
  shrinks to fit instead of running past the top edge.

- An agent can no longer lift its own approvals through Ait's tools. An agent that is not in an
  unattended mode (such as Claude Code "Bypass" or Codex "Full Access") cannot switch itself, or
  an agent it created, to a more permissive mode, and cannot answer a permission request of its
  own; these calls now return an explanation instead. Change the mode or answer the request in
  Ait when the task needs it. Agents in an unattended mode, and scripts that call the tools
  without naming an agent, work as before.

- Labels starting with `ait.` or `paseo.` can no longer be written through the agent tools
  (`agent_create`, `agent_update`); Ait writes them itself. Scripts that set such labels,
  including the old `paseo.parent-agent-id`, get an error and should use another label name.

## 0.3.11 - 2026-12-09

- Codex chats now suggest a follow-up prompt using Codex's native `thread/sample` endpoint, the way
  the Codex app does. After a turn, Codex predicts the next prompt with the chat's own model at low
  reasoning effort, and each suggestion counts as one more request on your Codex plan. Claude Code
  still makes none in plan mode or while your requests are billed to extra usage, so a Claude Code
  chat on a model that bills to extra usage shows no suggestions even with the setting on. Turn
  suggestions on or off per provider in Settings → host → Providers → Claude Code / Codex, or
  globally in Settings → host → Agents → "Suggest a follow-up prompt".

- A follow-up prompt suggestion in the message box now ends with a small Tab keycap on desktop
  and in the browser, so it no longer looks like the usual placeholder and shows which key puts
  it in the box. The keycap shows while the empty box has focus and goes away as soon as you type.

- Each agent turn that changes files ends with a card listing them. Its header shows how many files
  the turn changed and the lines it added and removed, and it updates while the turn is still
  running. Expand it to see each file with its own counts; pressing a file opens the workspace's
  diff beside the conversation, scrolled to that file. The list comes from the turn's own edit and
  write tool calls, so changes made outside the turn do not appear in it.

- Rewind now works with four more providers: Pi, Oh My Pi, OpenCode (2.2.0 or newer) and DeepSeek
  Harness. The rewind menu on one of your messages takes the conversation back to before that
  message, as it already did for Claude Code and Codex. The agent continues in a new native session
  and the original one is kept, so it can still be opened in the provider's own app or imported
  again. For these four providers only the conversation is rewound; files are not restored. MiniMax
  Code and Antigravity still have no rewind, because their current releases cannot copy a session
  up to a chosen message.

- DeepSeek Harness 0.2.0-rc.2 conversations load and import again. Reading an agent's history, or
  importing a session, failed against that release because its reply had dropped a field Ait
  required. A session you forked in DeepSeek Harness's own app can now be imported too; before, it
  was listed but the import failed.

- On macOS, the workspace "Open in" list finds JetBrains IDEs from their application bundles.
  IntelliJ IDEA, PyCharm, CLion, GoLand, WebStorm and the other JetBrains IDEs now appear when
  the app is in `/Applications` or `~/Applications`. Before, an IDE appeared only if its
  command-line launcher, such as `idea`, was on `PATH`.

- Links stand out in what you type and send. On desktop and in the browser, each URL in the
  message box sits on a tinted chip, so a shortened link reads as one link rather than text with
  `…` in it. In the conversation, a URL in your own message is a chip with a link icon: clicking it
  opens the page, a link longer than 64 characters shows its two ends, and selecting and copying it
  copies the whole URL. A sentence's closing punctuation after a URL, such as `.` or `)`, is no
  longer counted as part of it. In the mobile apps, a URL in your message is shown shortened in
  link colour and opens on tap; their message box is unchanged.

- Plan usage says more about a reset that is near. A weekly or other multi-day limit counts days
  and hours in its last two days, such as `resets 1d 5h`, and adds the local clock time in its last
  day, such as `resets 5h · at 03:00`. A limit measured in hours, such as the 5-hour one, adds the
  clock time in its last hour.

- Building the `ait-git` or local `ait` Arch package no longer downloads Electron again after the
  build directory is cleaned. Both recipes now keep the archive in `~/.cache/electron` (or
  `$XDG_CACHE_HOME/electron`) and reuse one that is already there. `ait-git` users get this once
  its AUR recipe is updated.

- Pictures in a conversation load again. Since 0.3.7, a picture that an agent's tool returned, such
  as a screenshot or an image file the agent read, did not load, and neither did a picture you
  sent when viewed from another device. The daemon stores these pictures in its data
  directory, and 0.3.7 closed that directory to the file requests the clients use to load them.
  Pictures from earlier conversations load too. The Host daemon must be upgraded.

- The workspace Notepad tab opens the notepad again. Since 0.3.7 it could not, because the notepad
  file is also kept in the daemon's data directory. Agents could still read and write the notepad,
  and its text is unchanged. The Host daemon must be upgraded.

- Notifications can be turned off. Settings → Notifications on the desktop app has a new
  "Show notifications" switch; turn it off and Ait stops showing desktop notification banners
  for agent results, permission requests and terminal attention until you turn it back on.
  Agents still show as unread, and mobile and push notifications are unaffected. The switch is
  on by default.

## 0.3.10 - 2026-12-07

- The model list in the schedule form opens at the same width as the one in the agent message box.
  Before, it was only as wide as the model button in the prompt box, which cut off model names.

- A picture sent to a Claude agent now shows on your other devices. Before, only the device that
  sent it showed the picture, and every other client showed the text `[Image attachment]` in its
  place. Earlier Claude conversations show their pictures too once the agent is reopened after the
  upgrade. The Host daemon must be upgraded.

- The desktop "Update available" notice no longer says that upgrading stops running agents and
  closes terminal sessions. Since 0.3.7, **Install & restart** keeps agents and terminals running.

- A long link no longer fills the message box. On desktop and in the browser, a URL longer than
  64 characters is shown as its first 32 and last 16 characters with `…` between them. The agent
  still receives the whole URL, and the draft, copy and cut keep it whole too. Editing the visible
  start or end of the link edits the link; deleting the `…` deletes the hidden middle with it. The
  terminal prompt and the mobile apps show links in full as before.

- Codex agents now say why they are waiting when Codex retries a request. Each retry adds a
  notice to the conversation with the cause, such as the selected model being at capacity, and
  Codex's own progress text. Before, the agent only showed as running, for minutes at a time
  when Codex backed off. The Host daemon must be upgraded.

- MiniMax models are listed once each, and **Thinking** is now its own switch next to the thinking
  effort selector. Turning it off uses the model's non-reasoning variant, and the effort selector
  only offers that model's native levels. Settings saved by earlier versions keep their meaning.
  The Host daemon must be upgraded.

- The sidebar's Git status and the changes panel now follow a local file change within about a
  second, where they could stay stale for up to a minute. The pull request shown for a checkout is
  read again about half a minute after a push instead of up to two minutes later. The Host daemon
  must be upgraded.

## 0.3.9 - 2026-12-07

- Claude agents in long conversations can send messages again after the daemon restarts or the
  agent is reopened. Replaying a conversation no longer stops at the entry limit of a single turn,
  so `provider session failed` no longer appears for conversations that are still far below the
  transcript size limits. The Host daemon must be upgraded.

- Experimental **Workspace Manager** tab, a new tab kind next to Bot and Schedule that you open
  from the new-tab menu and can close again. It starts a hidden coordinator agent in the workspace
  that takes your requests and delegates them through Ait's tools: agents in this workspace, or a
  new workspace plus an agent for separate branch-level work. It tracks them and reports back, asks
  you before anything destructive or outward-facing, and does not edit files or run builds itself.
  The agents it starts open as ordinary tabs and appear on the task board. It only shows while
  Experimental features is on, needs no Host daemon upgrade, and older clients still list the
  manager as an ordinary agent.

## 0.3.8 - 2026-12-06

- Codex and Claude Code workspace drafts can enable **Desktop control** under **Agent features**. The composer shows the workspace host whose macOS or Linux apps the agent can operate through Cua Driver.

- Antigravity plan usage loads faster and fails less often. The Host now remembers the
  Antigravity account it read, so opening the Usage page reuses that result instead of running
  `agy` again, several readers share one query, and a failed read keeps showing the last values
  read for the same account. A refresh no longer runs `agy models` again while the Antigravity
  login is unchanged. A window whose quota is used up no longer makes the whole card fail, and a
  window with no reset pending no longer shows a 1970 reset time. The Host daemon must be
  upgraded.

## 0.3.7 - 2026-12-06

- Claude agents no longer keep showing a reply that Claude Code threw away. When a reply ends
  with a tool call Claude Code cannot parse, Claude Code drops the reply and asks the model again;
  Ait now removes the dropped reply from the conversation too, and no longer uses it as the turn's
  answer. Such replies could contain made-up content, such as fake background task notifications.
  The Host daemon must be upgraded.

- Model pickers no longer show every provider as an error when several workspaces load at once.
  Opening a picker keeps the models it already lists while it checks again, and it always
  re-checks a provider that failed. A provider that waits behind others is no longer reported as
  timed out, and a workspace with one slow provider now finishes loading instead of checking the
  others again and again. The Host daemon must be upgraded.
- Archiving a workspace no longer runs the teardown of a fork's pull request checkout that you
  never approved. Before, a second workspace opened on the same folder could run it when it was
  archived last. The Host daemon must be upgraded.

- A message one agent sends another through Ait's `agent_prompt` MCP tool no longer interrupts
  the receiving agent's turn. It is added to the running turn, or, when the provider cannot do
  that, waits and starts as the next turn. Pass `activeTurnBehavior: "interrupt"` to interrupt as
  before, or the new `"queue"` to always wait for the current turn. A steered message that the
  provider refuses now waits for the turn instead of interrupting it, including messages you send
  with "steer" from the app. Bots no longer interrupt their own running turn. The Host daemon must
  be upgraded.

- Terminals now survive daemon restarts, crashes and app updates on macOS and Linux: the programs
  in them keep running, and open terminal tabs reconnect to the same terminal with its screen. A
  terminal host process holds them while the daemon is away; if no daemon comes back within a
  minute, for example after you quit Ait and its daemon stops, the terminals end. Updating the app
  no longer waits for busy terminals before restarting the daemon. Terminal activity starts unknown
  after a restart until the shell reports again. Terminals of a systemd-managed daemon still end
  when the service stops. The Host daemon must be upgraded, and the first upgrade to this version
  still ends the terminals of the older daemon.

- New worktrees now take your ignored local files, such as `.env`, from the source checkout. List
  them in a `.worktreeinclude` file at the checkout root, using `.gitignore` syntax; only files Git
  ignores are copied, existing files are kept, and copying finishes before setup, terminals and the
  first agent start. Worktrees for pull requests from forks, and restored worktrees, copy nothing.
  The Host daemon must be upgraded.

- A scheduled run no longer cancels an agent that asks you a question. The question card now
  appears in the agent's conversation and the run continues once you answer it; until
  then the run stays in progress and the schedule does not start another one. Requests to approve
  a tool still fail the run, as before. Affects every provider that asks questions, including
  MiniMax Code's `ask_user`. The Host daemon must be upgraded.

- An agent in a workspace can now find that workspace: every provider's agent process gets the
  workspace id in the `AIT_WORKSPACE_ID` environment variable, so the agent can rename or archive
  its own workspace through Ait's MCP tools. Agents outside a workspace do not get the variable.
  The Host daemon must be upgraded; running agents get it the next time they start.

## 0.3.6 - 2026-12-05

- New workspaces can be **Read-only**: the workspace uses the existing directory, and on macOS and
  Linux hosts the operating system keeps every agent process in it from modifying the project or
  your other files. Agents keep reading everything; the agent tool's own state directory (such as
  `~/.claude` or `~/.codex`) and the system temporary directories stay writable, so files you keep
  there are not protected. Use it for review, investigation and questions. Pick it in the isolation
  menu of the new-workspace screen, or pass `isolation: "readonly"` to the `workspace_create` MCP
  tool. An agent in a read-only workspace also cannot use Ait's MCP tools to open terminals, run
  scripts, create workspaces or schedules, or direct agents in other workspaces; that rule stops an agent from working around a refused
  write, not a program that calls the daemon on its own. The Host daemon
  must be upgraded; older clients show such a workspace as an ordinary local one.

- An agent that creates, prompts or waits for another agent through Ait's MCP tools no longer has
  to poll: when that agent finishes, fails, is stopped, is archived or waits for approval, Ait
  sends the caller an "Agent notice" once the caller is idle, and the caller starts a new turn to
  follow up. A notice never interrupts a running turn. `agent_wait` from such a caller returns at
  once with `status: "waiting"`. Notices are batched and limited to 12 turns per agent per hour;
  set `"agentWaitNotifications": false` in the daemon's `config.json` to turn them off. External
  MCP clients, Bot sessions and calls to other hosts keep waiting as before. The parent and
  schedule labels are now `ait.agent.parent-id` and `ait.schedule-*`; existing agents are migrated
  and clients still receive `paseo.parent-agent-id`. The Host daemon must be upgraded.

- Model pickers no longer sit empty while providers load. The Host discovers its providers as
  soon as it starts. A workspace opened for the first time shows the models already known and then
  updates them for that folder in the background. While a restarted Host rediscovers, the app keeps
  showing the models it had before. Opening a picker re-checks a provider only if it was last
  checked more than a minute ago; **Retry** always re-checks. Upgrade the Host daemon for startup
  discovery and per-folder reuse.

## 0.3.5 - 2026-12-04

- View or control another macOS or Linux computer signed in to the same account in Ait Desktop.
  Enable **Settings → About → Experimental features**, then open **Settings → Online Service →
  Remote desktop**. Each request needs approval on the target computer unless you enable unattended
  access in its permission settings.

- Agents can use the workspace browser in Ait Desktop. Enable Browser tools in Host settings to let an agent navigate, inspect a page, interact with it, and return screenshots.

## 0.3.4 - 2026-12-03

- A question Antigravity asks with its `ask_question` tool now opens the same question card as
  Claude Code and Codex instead of arriving as chat text: pick one or several of AGY's options
  or type your own answer, and the turn continues with it. Several questions get one tab each.
  Dismissing the card skips the questions, and a form the card cannot show is still asked in
  chat. The tool row reads "Ask user". The Host daemon must be upgraded.

- macOS now shows online devices' plan quotas in a menu-bar panel, with remaining percentages,
  reset times and a pinned plan. Signed builds include small and medium desktop widgets for
  macOS 14+. Closing the last window keeps quotas updating; choose Quit Ait to exit.

- macOS updates no longer depend on GitHub being reachable. When an update download fails, Ait
  downloads the same verified files from the mirror at `download.aitapp.cn` before reporting an
  error.

## 0.3.3 - 2026-12-01

- Antigravity runs its own orchestration inside Ait. AGY's native child agents appear in the same
  agent list and timeline as the ones you start, and a tool approval from a child is answered in
  the requester's view instead of a separate writer. The run row reports the stage AGY verified
  and the model it used, a stage without a label shows only the stage, and a read-only SQLite
  restore keeps the stages without counting their usage again. A provider tool reports AGY's
  quota as a percentage with its rate and freshness; a quota that cannot be mapped is reported as
  unknown instead of a guessed token budget. `/btw` works with Antigravity too: the side question
  runs in a native AGY branch with tools and MCP disabled, and the model and thinking effort must
  match exactly in that process's model catalog.

- Antigravity 1.5.16 or newer forwards the approvals of its native subagents. On an older
  version a native subagent that needs a tool approval can wait without asking anything. Upgrade
  the CLI and start a new session so the new binary is used; a running session does not pick up
  the replacement on its own.

- A workspace keeps the base branch you pick. The branch chosen when creating a workspace is now
  the one its changes, commit list, "ahead/behind" counts, local merge, new pull request and
  Reset workspace use, instead of the repository's default branch. Change it at any time from
  the Git menu → "Base branch"; the choice is kept when a workspace is archived and restored.
  Most workspaces created earlier pick up the branch they were created from after the host
  restarts. Ones that checked out an existing branch as it was, and recent GitHub pull request
  checkouts, compare with the default branch until you pick a base there.

- Agents that delegate through Ait's tools recover from a refused call. An Oh My Pi agent now
  sees the daemon's own reason when it refuses a tool call, such as a missing model, instead of
  a generic failure. The model list gives each model a `providerModel` value to pass as
  `provider` when creating an agent.

- Oh My Pi and DeepSeek Harness models are named `provider/model`, like every other provider's,
  so an agent selects one as `omp/mafia/MiniMax-M78` instead of a quoted JSON array. Agents,
  presets, schedules and profiles saved with the old names keep their model.

- Follow-up prompt suggestions. After a turn in a Claude Code chat you started, the prompt Claude
  predicts you will send next appears as grey text in the empty message box. Press Tab on desktop,
  or tap "Use suggestion" on any device, to put it in the box and edit it; nothing is sent until
  you send it. Each suggestion is one more model request on your plan. Claude does not predict
  after every turn: it skips the start of a conversation and turns where it has nothing useful
  to offer. Turn suggestions off in Settings → host → Agents → "Suggest a follow-up prompt".
  Agents started by another agent, a schedule or a Bot never ask for one.

- The message box recalls the prompts of the session. Pressing Up walks the prompts of the
  loaded conversation, so it works for the first prompt of an agent and after a restart, not only
  for the prompts one editor had sent. Down past the newest prompt returns your draft, prompts
  written by a schedule or a bot are left out, and the list stays fixed while you walk it. Recall
  only reaches the history that is loaded.

- More files are syntax-highlighted in the file editor, file previews and diffs: Terraform/HCL,
  TOML, shell scripts, SQL, Dockerfiles, Ruby (including Gemfile and Rakefile), Lua, Kotlin,
  INI/properties and Protocol Buffers.

- Antigravity Local Permissions now asks for approval when AGY needs it. The permission card
  preserves AGY's original allow and refuse choices, and the selected option resumes the tool.
  Cancelling or closing the conversation withdraws pending approvals.

- Long conversations use less renderer CPU and memory. A streaming conversation no longer copies
  and serializes the whole transcript, the web loader clock only ticks at step boundaries and
  pauses while the window is hidden, the syntax highlight cache is bounded by source size, and
  the image preview cache keeps at most 64 MiB of images.

- The MCP agent tools answer with less. `agent_create` returns the agent entry, a phase and an
  error instead of the full snapshot twice, `agent_get` and `agent_wait` share one compact
  snapshot, and `agent_list` takes a reach level that scopes it to the workspace that asks.

## 0.3.2 - 2026-11-30

- Fewer notifications from work you did not start. A new host setting, Settings → host → Agents →
  "Notify when background agents finish", turns off the "Agent finished" notification for agents
  started by another agent, a schedule or a Bot, and for scheduled runs on your own agents. It
  applies to desktop, mobile and push notifications at once. Those agents still show as unread,
  and errors and permission requests always notify. The setting is on by default.

- Antigravity tools denied by local permission rules now show an information card. A turn that
  ends normally after a denial no longer reports an account or permissions error when AGY returns
  no reply text.

## 0.3.1 - 2026-11-30

- Setting up a GitHub App review channel is easier. Ait discovers the App installation and the App
  slug from the repositories you connect, so the Bot mention no longer has to be typed by hand, and
  the first save shows the command to use in a pull request comment. The review status reports the
  model and reasoning in use, a review follows the language of the request, and a pull request keeps
  only the review of its latest commit.

- Security hardening. Share guests can no longer replace `ait.json` or `paseo.json` in a project
  worktree, or through a padded or differently cased file name. Sandboxed worktree Agents can no
  longer rewrite other checkouts' Git state or Pi's extensions, MCP, model and trust files. Feishu
  and Lark Bot replies download images only from public addresses, without a proxy, and stop at
  10 MiB. Opening a path in a Windows `.cmd` editor keeps `%`, `!` and other cmd.exe characters
  literal.

- Find every workspace Bot from one place. With Experimental features on, a Bots row at the top
  of the sidebar opens a page listing the workspaces that have a Bot across all connected hosts,
  with each Bot's state and model. Select one to open that workspace on its Bot tab.

- The workspace details card and the issue, pull request and context usage cards now appear above
  the desktop browser pane instead of behind the page.

- The BTW window opens beside the main content column, so it no longer covers the Explorer sidebar
  when that sidebar is docked on the right.

- The Git button, its panel and the pull request panel now follow pull requests that change
  outside Ait. A pull request an agent opens from the shell, finished checks, reviews and merges
  reach them within the sidebar's refresh interval, and commits made outside an agent turn no
  longer wait for the next background fetch.

## 0.3.0 - 2026-11-28

- Bot can review pull requests through a GitHub App. Bind one GitHub App installation to several
  repositories, then let Ait receive the webhook, admit mentions, review requests and
  assignments, and post a review from a temporary worktree. A GitHub App private key is accepted
  as a multi-line PEM, and a review keeps its own session so it neither waits for nor blocks the
  Bot's own work.

- Antigravity agents now receive Ait's orchestration tools automatically, like the other
  built-in providers. Calls that AGY wants approved are denied outside Full Access. Verified
  with AGY 1.5.18; turn off agent MCP injection if an older AGY can no longer open sessions.

- An Oh My Pi turn that fails because the agent exited now reports the exit reason instead of a
  generic write failure. Events queued before the failure are returned before the error.

## 0.2.29 - 2026-11-27

- Desktop and mobile recommend an official service entry by IP. Choose Mainland China, Global,
  Automatic, or a custom URL from sign-in or Online Service settings.
  The daemon also detects an official entry for machine authorization and Hub connections.

- Start an Oh My Pi agent directly with `/goal`. Goal startup now reserves execution until
  the native run begins, Stop pauses pending goals, and native token budget limits display
  correctly. Goals stopped before the first reply survive reopening. Initial commands retain
  extension ownership and creation retry protection.

- Vibe now shows each worker’s task, model and status, with direct access to its conversation.
  Its control stays visible before any workers start, and disconnected sessions mark task states
  as unconfirmed.

- Menus, workspace details and other popups opened over the desktop browser pane now appear
  above the page instead of behind it.

- The signed-in account name in the sidebar footer keeps the full width of the button, with the
  remaining time shown underneath, so a narrow sidebar no longer truncates the name.

- Antigravity sessions can run in AGY's Auto mode: edits and commands AGY judges safe run
  without asking, while irreversible actions still need approval and are denied in headless mode.

- Scheduled tasks can now pick provider features such as the permission mode, next to the
  model, the thinking level and the mode.

## 0.2.28 - 2026-11-26

- Share a workspace, project, or Host directly with people. Generate and copy the invitation
  link from Ait by email or username.

- Busy hosts no longer disconnect just because a subscription could not be released immediately.
  Recovery keeps saved chats and drafts visible, restores subscriptions gradually, and groups
  connection notices. Host resource monitoring no longer holds up other host requests, and desktop
  connection diagnostics are saved in the application log.

- Approval cards wait up to one minute for host confirmation. A lost response keeps the result
  unconfirmed and prevents duplicate submission; you can check its status or open the session.
  Structured questions retain their separate timeout.

- Fixed completed replies keeping the running animation and Stop button when a submitted
  message's confirmation arrives outside the viewed history or after its local row is replaced.

- Ait asks Claude, Codex and other providers for plan usage far less often: about twice an hour
  on an idle host and at most twelve times an hour while agents work, down from about fifty.
  Usage figures can now be up to five minutes behind during work; Refresh still reads at once.
  Failed usage reads back off for up to fifteen minutes instead of retrying every poll.

- Fixed completed agent turns appearing active again after an idle snapshot when a delayed
  start event or history response arrives, leaving a stale Stop button in the composer.

- Fixed BTW cold starts being cut short by the question's acceptance deadline. A failed
  auxiliary startup now returns a rejected receipt so the question can be retried.

- Workspace Bots and their agents can read retained output after a terminal command exits.
  Scoped tools omit directory arguments they cannot accept and explain how to correct invalid
  directory or provider/model arguments when creating agents.

- Older desktop clients keep their Bot page when connecting to a shared-context Host, instead
  of being told to update the Host. Their per-chat reset is refused without changing shared
  context; update the client to reset the Bot context.

- Hosts served by another region of the online service now show online and open normally. When the
  service announces Hub `redirect`, the app connects to that region's Hub for those Hosts, follows
  redirects after a Host moves, and keeps the account's own connection for everything else.

- Add independent `aitd-bin` and `aitd-git` Arch packages with an opt-in systemd user service.
  Stable releases can publish both desktop and daemon binary recipes; Git recipes remain locally maintained.

- Bots accept compatible application-bot sender identities from Feishu and Lark. After a restart,
  uncertain executions keep their records while fresh context resumes inputs that never ran.
  In-flight channel replies have up to ten seconds to finish during shutdown.

- A Workspace Bot now shares its context across chats and channels. Each Feishu group can
  independently listen to every message or respond only to mentions, and direct chats can be
  paused separately. Bots can read messages from other bots, rich text and card bodies, stay
  silent during unrelated group conversation, and send task updates back to their source thread.
  Resetting the Bot context affects every entry point; upgrade storage requires a backup before
  downgrading.

- Fixed Feishu and Lark channel lists being rejected by the generated WebSocket response validator.
  Feishu QR setup now displays status-query errors and can retry the same scan without creating
  another app.

- Codex sessions can resume and accept queued input when native subagent discovery fails.
  Discovery finishes before the native writer resumes, so its failure cannot interrupt a Goal
  that has already continued.

- Antigravity now runs its main session through the official ACP command. Older AGY versions
  that support ACP keep working, and the app asks you to upgrade when the installed version
  cannot do something, such as attaching an image or restoring a session.

- Antigravity sessions can run inside a sandboxed Worktree on macOS and Linux. Writes stay
  inside the Worktree, and your global Antigravity settings are protected from changes.

- OMP sessions can start Vibe mode, where the main session manages persistent workers, and can
  delegate to sub-agents on other Providers such as Antigravity and Codex. The Advisor and the
  other quick switches now show their real on or off state.

- The Goal panel works with OMP again. Goals are detected from the running session instead of
  the command list, and the mobile card shows status, usage and a horizontal row of actions.

- Opening a native sub-agent tab no longer breaks the parent turn when live output is still
  arriving, and the history loads once the agent has detached.

- Forking a reply that was streamed while you watched it now works instead of failing with an
  invalid message.

- The host settings page no longer offers an Update daemon action that the standalone daemon
  cannot perform.

## 0.2.27 - 2026-11-25

- Agents can work across the hosts of one account. `host_list` shows the account's other hosts and
  whether each can take calls, and the agent, workspace and provider tools (13 of them, from
  `agent_create` to `profile_list`) accept an optional `hostId` that runs them on that host, so an
  agent can create, prompt and wait for agents there. A host accepts such calls only after you turn
  on `mcp.acceptPeers` (off by default); turning it on trusts every host of the account, because
  another host's agent can then run agents, in any mode, in any directory on this one. It needs an
  account service that supports peer sessions, and it does not change calls without `hostId`.

- The account and help menus, the sidebar host menu and the host picker for opening a project or
  importing a session keep the host rows they were opened with. A host that goes offline no longer
  moves the highlight to another machine or lets Enter reach a different host, an offline host that
  is still registered can still open its settings, and the host monitor says that the machine is
  offline in the title bar while the last sample stays readable
  ([#844](https://github.com/ait-app/ait/pull/844)).

- The Sign in tile on the home screen opens Settings and Online service instead of the login
  website, and it is hidden on a client without an online service account
  ([#840](https://github.com/ait-app/ait/pull/840)).

- A tool without a typed detail shows its leading argument in the collapsed header and lays out its
  input and output by content instead of raw JSON: short values as label and value rows, code and
  commands as code blocks, MCP results unwrapped, and images counted instead of printed
  ([#841](https://github.com/ait-app/ait/pull/841)).

- The agent directory is delivered page by page within the Hub message limit, so the first
  synchronization of a large account no longer exceeds that limit, closes the relayed session and
  repeats on every reconnect
  ([#843](https://github.com/ait-app/ait/pull/843)).

- A host that embeds the provider runtime can read an Agent's stored timeline rows, its subagents
  and its events
  ([#838](https://github.com/ait-app/ait/pull/838)).

- A prompt can carry up to 192 KiB of text, so a message that is wrapped in its own context is not
  cut short
  ([#839](https://github.com/ait-app/ait/pull/839)).

- An unattended session can be kept to the MCP servers it brings. The provider option strictMcp
  keeps a Claude or Codex session to those servers, strictMcpKeep names the inherited servers it
  may keep, and provider.mcp.list.request lists the servers a session in a directory would load
  ([#836](https://github.com/ait-app/ait/pull/836)).

- Antigravity keeps the reason of a protocol failure and collects the native logs of the session
  ([#842](https://github.com/ait-app/ait/pull/842)).

- The SQLite dependency is updated to 0.41 for RUSTSEC-2026-0459
  ([#837](https://github.com/ait-app/ait/pull/837)).

## 0.2.26 - 2026-11-24

- The Git control at the top right of a workspace is one button that is always pressable. It
  commits, rebases, pulls, pushes, merges the PR, opens the PR, creates the PR or resets a delivered
  workspace, and a state it cannot fix in one press, such as conflicts or an unknown Git status,
  opens the panel instead of showing a disabled label. A PR that can be merged is merged from
  this button with the merge method you chose, so the separate "Merge PR" button is gone.
- The Git menu is now a panel with a status summary and the groups Changes, Sync, Pull request and
  Local. An action that cannot run is greyed out and says why in the row instead of in a toast
  after you click. When a PR allows more than one merge method, you choose it once on a sub-page
  and it is remembered on this device for each host and project. "Merge locally" names the branch
  it merges into, and "Reset workspace" sits last in the destructive style; once your work is
  merged, its confirmation is a single short question.
- A branch that has diverged from its remote copy is fixed with "Rebase remote", which replays
  your commits onto the remote branch, keeps local merges, moves no other local branch, and leaves
  the checkout unchanged if it hits conflicts. It refuses a branch whose rebase would duplicate
  commits that are already published, such as one that was rebased onto its base branch after it was
  pushed, and a branch that is pushed to a different remote branch. It replaces "Pull and push" and
  needs a host that supports it; on an older host the button shows the state and opens the panel
  ([#833](https://github.com/ait-app/ait/pull/833)).

- The feature menu in the composer collects the session feature switches and the operations they
  allow, and names the built-in features in all nine languages with the command beside the name. The
  native Goal state of a Codex or OMP session appears as a capsule next to the change count with the
  operations that session allows, such as editing, pausing, resuming and clearing it. A token budget
  is shown only when the host reports one
  ([#832](https://github.com/ait-app/ait/pull/832)).

- When you are signed in, the account entry sits first in the sidebar footer and fills the row, so
  the host and new-project icons move to the right
  ([#831](https://github.com/ait-app/ait/pull/831)).

- A message sent to a MiniMax Code agent right after a turn was cancelled is delivered instead of
  refused. The prompt is resubmitted while the runtime still reports the previous turn as active,
  and a session state update that arrives late no longer counts as the prompt being accepted
  ([#830](https://github.com/ait-app/ait/pull/830)).

- A long chat that contains rows without a height no longer crashes the message list. The
  synchronous row measurement is limited to eight passes per frame and the remaining work
  continues on the next frame
  ([#834](https://github.com/ait-app/ait/pull/834)).

## 0.2.25 - 2026-11-23

- Stopping an Agent refreshes that session's authoritative state, clearing a stale busy indicator
  when the host has already finished while preserving a turn that is still running.

- OMP slash commands distinguish native extensions and aliases from Ait-managed built-ins.
  Ambiguous ownership is reported before an input can be sent or a local shortcut can archive a session.

- Model presets and ordinary model choices now have separate selection states. Selecting an
  ordinary model exits the preset and restores independent role and fallback settings; changes
  saved in the selected preset are used on later turns.
- Running Oh My Pi subagents can be guided or stopped from their parent Agent when the parent
  session is connected and owns the native writer. The rest of the parent session continues.

- A user message that a harness filled with XML-style context blocks, such as a Claude Code
  `<system-reminder>`, pasted content or an IDE selection, shows those blocks as collapsed
  sections instead of raw markup. A block is recognized only when it cannot be ordinary prose, so
  HTML and a sentence that mentions a tag inline stay part of the text, and the session preview
  and the one-line titles use the prose alone
  ([#817](https://github.com/ait-app/ait/pull/817)).

- A failing Agent keeps the RPC context it failed in, so the failure is answered and logged under
  the request that caused it. The Agent I/O error now says that the operation failed and asks for
  the current state to be checked, instead of promising that the same key can be retried
  ([#823](https://github.com/ait-app/ait/pull/823)).

- Forking an Agent from inside a running Codex tool call works again. The boundary is resolved
  against the whole projection and the history up to it is exported in the state it had at that
  point, so a tool that finished after the boundary no longer refuses the fork
  ([#824](https://github.com/ait-app/ait/pull/824)).

- Claude, Codex and MiniMax Code ask for permission automatically by default, so a new session no
  longer waits for a permission mode to be picked. A Bot session, an ephemeral Claude probe and a
  resumed MiniMax session keep the permissions they had. Antigravity and MiniMax Code can also
  generate the metadata of a title, a branch name, a commit message or a pull request with an
  auxiliary small model, such as gemini-4-hydrogen, gemini-3.8-flash, gpt-oss-120b or MiniMax
  M3.1 Flash, in an isolated turn that may not use a tool
  ([#825](https://github.com/ait-app/ait/pull/825)).

- Signing in from the welcome screen opens a page that confirms the account, lists the hosts on it
  with their state, and offers to open the projects once a host of the account is online. A sign-in
  that finishes after its sheet was already closed still lands on that page
  ([#828](https://github.com/ait-app/ait/pull/828)).

## 0.2.24 - 2026-11-22

- The MCP tool catalog was reorganized, and every tool is now named `<domain>[_<object>]_<verb>`, such as `agent_create`, `schedule_pause`, `bot_ticket_list` and `ticket_report`. The previous names still work: `tools/list` shows only the new ones, but `tools/call` resolves a retired name to its tool, rewrites the argument names that tool used before and grants nothing its tool does not; every retired name is counted and logged on its first call and on each doubling, and none of them is removed before 2026-12-22. Argument names were aligned as well, with `agent_update.title`, `scheduleId` on the schedule tools, `heartbeatId` on `heartbeat_delete` and `schedule_update.modeId`, the new `heartbeat_list` returns the calling agent's heartbeats, and `kill_agent` now returns the archive result ([#814](https://github.com/ait-app/ait/pull/814)).

- Every workspace has one notepad that the daemon holds for it, and the agents working in that workspace and the people opening its Notepad tab use the same one. Agents read and write it through the `notepad_read` and `notepad_write` tools, where an append adds a block signed with the author and the time instead of overwriting anyone, and a replace has to name the revision it read or it is refused with the current revision. The tab polls every three seconds while it is focused, autosaves with the revision it read and offers a reload on a conflict, and a host without the feature shows a hint to update the host ([#814](https://github.com/ait-app/ait/pull/814)).

- The notepad is now a Markdown file in the data directory, at `<data-dir>/notepads/<workspace id>/notepad.md`, outside the checkout, and the Notepad tab opens it in the same file editor as any other file, so live updates, conditional saves, conflict prompts and the Markdown preview all come from the file pane. The file is created on the first read, a non-empty `.ait-notebook.md` from earlier versions is imported once and left untouched, and notes written with a build of today's main are not carried over. The notepad is read-only on iOS and Android, where it shows a rendered preview ([#815](https://github.com/ait-app/ait/pull/815)).

## 0.2.23 - 2026-11-22

- The Android build no longer hides the app from Google Play on devices that do not report the portrait feature, such as Chromebooks and desktop-style devices. The Expo config keeps the app locked to portrait, which Android reads as a hardware requirement, so a config plugin now declares it as required="false"; the lock itself stays as it is on phones, because it is a layout preference rather than a hardware need ([#809](https://github.com/ait-app/ait/pull/809)).

- While the online service is signed in, the sidebar footer replaces the Import session, Help and Settings buttons with a single account button that shows the account name and how long the account has left, and those three actions move into its menu; signed out, the footer keeps its three buttons. The time left names its scale only while a week or more remains and is counted in whole days below two days and in whole hours below that, then "Expired"; an account without an expiry shows "Never expires". The account snapshot only records the expiry seen at sign-in, so the button re-reads it from the service every 10 minutes while the app is visible and the account is online, and falls back to the saved value ([#810](https://github.com/ait-app/ait/pull/810)).

- The sidebar host status line shows only the host name, CPU and memory. The network upload and download readings are gone from the line and the two readings are grouped at the right edge instead of being spread across the row, while the details popup is unchanged and still shows the network rates and the history chart ([#811](https://github.com/ait-app/ait/pull/811)).

- The sidebar account menu now ends with Sign out, which runs the same account_logout command as the Settings button without a confirmation and reports a failure as a toast, because the menu has already closed. A second click is ignored while a sign-out is still running ([#812](https://github.com/ait-app/ait/pull/812)).

## 0.2.22 - 2026-11-21

- Usage is no longer a modal. Every host has its own Settings → Host → Usage page, opened from the sidebar Usage row or from the usage summary, with the host chosen among the connected ones. The plan-usage cards, the usage history chart and the per-host tables were redesigned for that page, the modal's host filter and its options popover are gone, and the compact layout closes the sidebar before the page opens ([#803](https://github.com/ait-app/ait/pull/803)).

- The sidebar no longer has a Usage row, because usage now lives in each host's settings page. The usage summary stays in the sidebar only while windows are pinned, and clicking it opens the usage page of the host it reports; the old "Summary in sidebar" switch is gone, since pinning now controls the summary, window rows can always be pinned, and the stored "usage" sidebar preference is migrated once and dropped ([#805](https://github.com/ait-app/ait/pull/805)).

- The Shared row is hidden while both shared lists are empty. "Shared with me" and "Shared by me" are now read from every connected Host instead of only the incoming list, so the row disappears when there is nothing to share, and the Settings → Appearance toggle still keeps a row the user turned off hidden ([#806](https://github.com/ait-app/ait/pull/806)).

- The new workspace form gives the worktree isolation level its own icon, so the isolation picker no longer draws the same glyph as the branch picker next to it. Local, New worktree and Sandboxed worktree now read as a progression, and the icons match the ones the sidebar uses for worktree workspaces ([#802](https://github.com/ait-app/ait/pull/802)).

## 0.2.21 - 2026-11-21

- Creation receipts are no longer limited by the size of the JSON registry. Each receipt is stored in its own row in `creations/receipts.sqlite3`, keyed by receipt ID, so a creation intent that carries inline images can no longer push the whole history past the aggregate file limit. The original `creations/receipts.json` is kept as a pre-upgrade backup and is imported one record at a time in a single transaction; a failed import is rolled back and retried on the next startup, the idempotency algorithm and the serialized intent are unchanged, a disk-full failure is reported as `resource_exhausted`, and committed receipts stay available for replay. A daemon that is downgraded reads the pre-upgrade JSON, and receipts created while downgraded are not merged into an already migrated database ([#793](https://github.com/ait-app/ait/pull/793)).

- "Archive workspace" moved out of the Git button and is now the last item of the workspace actions menu (⋯) next to the title, with its shortcut hint and pending state, on wide and compact layouts; the sidebar workspace menu and the keyboard shortcut are unchanged, and the command palette keeps "Archive workspace" as an entry of its own. Where the Git button used to recommend archiving, it now recommends "Reset workspace" when the reset can actually run — a managed worktree with a known initial branch and an origin — and otherwise shows no primary button. The wide header title is a breadcrumb that reads project name › workspace name and leaves out a project name that only repeats the workspace name, while the compact header keeps its two lines and now lists the terminal profiles in the tab switcher footer ([#796](https://github.com/ait-app/ait/pull/796)).

- The new workspace form asks for the isolation first: the Local / Worktree / Sandboxed worktree picker is now shown before the starting branch picker, in the compact and in the desktop layout. Only the order changed; the visibility rules and the control behaviour are the same ([#798](https://github.com/ait-app/ait/pull/798)).

- In the web and desktop layout, resting the pointer on a link to an issue or pull/merge request of the workspace's own repository opens a card with its title, repository and number, author, last update, diff size, changed files and state; the card opens only for a link that resolves against the workspace's remote, and GitLab links carry no diff size. The "Workspaces" heading above the workspace list is gone, and its display-preferences button now sits on every project row, revealed on hover like the neighbouring buttons and always shown on touch layouts ([#797](https://github.com/ait-app/ait/pull/797)).

- A MiniMax Code `ask_user` questionnaire now opens as one popup question per step instead of one tab per form field: the native step order, the header, the description and the option descriptions are kept, and the extra free-text field of a step becomes that question's single input. The answers are converted back into the native form fields, and a question's description is now shown under the question text for every provider that sends one. The read-only questionnaire renderer is gone; an expanded "Ask user" row shows its input and output like any other tool, while the collapsed row still shows the question text ([#795](https://github.com/ait-app/ait/pull/795)).

- The Antigravity provider lists each model once and offers its thinking levels separately. The effort variants that the native catalogue prints as separate models (for example `gemini-4-neon-high`) are grouped into the model they belong to, and the levels become that model's thinking options ordered from low to max; other models keep their full record and no thinking options. A session is started with `--model <model> --effort <level>`, and the effort argument is left out when no level was chosen. A level the model does not offer is rejected instead of being passed on, a full variant slug saved before grouping still resolves to a model plus an effort, and an explicitly chosen level overrides the one named by the slug ([#794](https://github.com/ait-app/ait/pull/794)).

- The Workspace Bot can send images on the channels that support them: a Markdown image is parsed and loaded with a bounded size, and the picture is sent natively through Telegram, Feishu/Lark and QQ. The channel capability boundaries are documented, and a channel that cannot carry media keeps its previous behaviour ([#791](https://github.com/ait-app/ait/pull/791)).

- The desktop browser view no longer crashes while it is torn down, and the page it shows is kept during the teardown. The browser-view destroyed event no longer throws when the view releases its web contents, and the teardown race is covered by a regression test ([#790](https://github.com/ait-app/ait/pull/790)).

- The Host daemon must be upgraded for the Bot channel media change.

## 0.2.20 - 2026-11-20

- Export the entire saved Timeline, or its conversation messages and voice transcripts, as readable Markdown or inert HTML from context details without interrupting an active turn. Saved result cards and attachment references are preserved; size limits fail explicitly instead of truncating. Downloads are single-use, cancellable and checked against the receipt size; missing artifacts never trigger an automatic re-export. Older hosts show the feature as unavailable. This adds typed export/cancel RPCs and SDK methods plus narrowly validated-origin GET/OPTIONS CORS on the existing file-download endpoint; existing message schemas, token/visitor authorization and provider-native interfaces are unchanged ([#656](https://github.com/ait-app/ait/pull/656)).

- Group chats and private chats are open to every sender on all message channels. Telegram, Feishu, Lark, WeChat, QQ and iMessage no longer filter senders, so an unfamiliar group member or a private-chat user is no longer silently dropped by an outdated list. The old sender list is kept only for compatibility and is no longer checked or used for admission, the sender input field and the QQ pairing whitelist are removed, and the platform credentials, connection checks, group switch, Telegram mention and reply triggers and the Feishu and Lark mention triggers stay as they are ([#781](https://github.com/ait-app/ait/pull/781), [#783](https://github.com/ait-app/ait/pull/783), ADR-290, which supersedes ADR-289).

- A Codex turn that returns a finished text-only message asynchronously is no longer treated as a question. A message is a question only when it carries a questions payload; a text-only async message now uses the existing assistant timeline and completion paths, so the question parser can no longer reject a whole history page and block the next turn when the session is reopened ([#782](https://github.com/ait-app/ait/pull/782)).

- Archiving a workspace or session keeps its connection when the daemon worker queue is saturated. Only the periodic activity heartbeat is shed, an admission error stays correlated with its request, a late desktop send after the Hub session closed is harmless and forwards the close reason to the renderer, and an SDK subscription release is bound to the connection that started it ([#784](https://github.com/ait-app/ait/pull/784), ADR-291).

- The mobile app no longer freezes while the provider list is refreshed. The refresh query now starts a new refresh instead of reusing a settled batch, so the loop stops running on resolved promises without ever yielding ([#786](https://github.com/ait-app/ait/pull/786)).

- The BTW window stays above the keyboard on phones. The native modal viewport and the shared keyboard animation keep the window above the Android and iOS keyboards, the window height and drag range are capped to the space that is available, and the saved drag position is restored when the keyboard closes ([#779](https://github.com/ait-app/ait/pull/779)).

- Cancelling an OMP turn while input is being delivered is bounded. Cancelling the pending input and the turn share one 10-second budget when replacement input is admitted; on timeout the live session is closed and the queued input is dispatched through a resumed session, and the OMP process group survives the shutdown wait so an interrupted shutdown can still be retried or cleaned up ([#780](https://github.com/ait-app/ait/pull/780)).

- The workspace browser stays aligned with its pane when the window is zoomed. The pane bounds are converted from host page pixels to device-independent pixels and the guest zoom is mirrored onto the embedded view, so the page is no longer drawn above and to the left of the pane or scaled wrongly after View to Zoom In ([#777](https://github.com/ait-app/ait/pull/777)).

- Updating an Agent with an unchanged record no longer rewrites the agent registry or wakes the directory observers. The records are compared under the registry lock before the shared snapshot, the last change time and the write state are updated ([#778](https://github.com/ait-app/ait/pull/778)).

- The Host daemon must be upgraded for the Bot channel, relay and OMP fixes.

## 0.2.19 - 2026-11-19

- MiniMax Code models and thinking levels are now chosen separately: every model is listed once (for example `M3.1-Flash` and `M3`), and the thinking variant and effort move into that model's thinking options (`Default`, `Low`, `Medium`, `High`, `Xhigh` and `Max` for `M3.1-Flash`; `Off` and `Thinking` for `M3`). The non-thinking `M3.1-Flash` entry is no longer refused with `Invalid model reasoning`, variants the native agent rejects are left out of the thinking options, a model chosen without a thinking option keeps the current variant when possible and falls back to the model's other variants when the native agent refuses it, and saved configurations that hold a full native value keep working ([#774](https://github.com/ait-app/ait/pull/774)).
- QQ private messages are answered again: a message ID longer than 128 bytes was dropped while the message was being accepted, so a long-ID private message never reached the model. A long ID now uses a SHA-256 deduplication key, the complete original message ID is kept for the passive reply, and a duplicate inbound message is still executed and delivered only once ([#775](https://github.com/ait-app/ait/pull/775)).
- Ordinary chat is answered directly instead of going through the workspace: a greeting no longer requires a workspace lookup, and when the current session exposes no Ait tools the Bot says so instead of reaching for local configuration and HTTP calls, which made a single "hi" run 116 shell calls and take about 11 minutes to answer ([#775](https://github.com/ait-app/ait/pull/775)).
- The Host daemon must be upgraded for the QQ and Bot instruction fixes.

## 0.2.18 - 2026-11-18

- Test feature: a Workspace Bot task can follow the pull request its agent opens (or one the Bot names), on GitHub or GitLab through the Host's signed-in `gh` or `glab`. Review comments by people who can write to the repository (on GitHub the owner, and organization members or collaborators whose write access Ait confirms once per person; when it cannot, for example because the Host's account cannot push to the repository, their comments count as anyone else's; after three failed lookups the comments waiting on them go to the Bot, and that person's later comments are looked up again), requested changes and failed checks go straight to the task's agent once it is idle, marked as data from the forge rather than instructions, with titles, names and paths quoted on one line, without involving the Bot; comments by anyone else only reach the Bot, which tells you, bot accounts are ignored, and your unsubmitted review drafts are not read. The Bot hears when the pull request is merged or closed or its checks pass again, and whenever the agent reports it is blocked, done or failed; a merged pull request closes the task as done, which a new comment within 7 days reopens, and a task the Bot closes after reporting to you keeps following its open pull request until it is merged, including your own review from the same account. Cancelling a finished task stops following its pull request, and so does a pull request the forge reports missing eight reads in a row, including a deleted repository or one the Host's forge account can no longer see (also while access is temporarily lost), which the task records and tells the Bot about. An agent that reports it is blocked can ask one question, shown on the task; the Host owner can answer it in the task details, or the Bot can pass on an answer you give it in chat, and the answer reaches that agent directly (it is refused if the task has meanwhile moved on to another agent's question). The Host daemon must be upgraded; tasks that used these features cannot be read by an older daemon.

- The Workspace Bot hears again from a schedule Agent kept after its run ("After each run: keep"): only the run itself is reported by the run result, and later turns you or the Bot start notify as for any other Agent. At the open task limit, Ait also deletes tasks that a crash left without any Agent for over an hour, without waking the Bot.

- Model presets are reworked in the provider settings: a preset can now reliably take over the model you already selected, the list shows the upstream provider next to the model name, presets are pinned to the top of the settings and the model cards, and the OMP per-role fallback model chain can be edited and applied. Reading the provider catalogue no longer runs one probe process per model on every keystroke, so switching presets is fast ([#765](https://github.com/ait-app/ait/pull/765), ADR-286).
- The key strip under the terminal on phones is regrouped and restyled: Esc and Tab sit above the modifiers they combine with, the arrows form their own cluster, Paste and the keyboard toggle become icon buttons above a wide Enter, a latched modifier inverts until the next key, and the two rows line up on web. Every control, test id and key behaviour is unchanged ([#764](https://github.com/ait-app/ait/pull/764)).
- An Agent that an active or paused schedule points at is no longer closed by closing its tab, a bulk close or a pane close; the app warns instead ([#763](https://github.com/ait-app/ait/pull/763)).
- Claude usage readings send the native client headers again and read the rate-limit delay from the provider: an HTTP 429 is now reported as a rate limit instead of a generic failure, and a forced refresh waits for the delay the provider asked for ([#762](https://github.com/ait-app/ait/pull/762), ADR-285).
- Errors that used to disappear now reach you: the settings screens (providers, host, metadata model, agent and terminal profiles, daemon restart and stop, app update) report failures instead of showing nothing, pausing, resuming, running now or deleting a schedule reports a failure instead of looking like a press that did nothing, and adding a host now uses the connection URI you typed in the Advanced section instead of the default address ([#761](https://github.com/ait-app/ait/pull/761)).
- Text you typed is no longer lost: the workspace notebook keeps autosaving while you type, a message the composer turns down stays in the input, Escape in the slash-command popup clears only the command, a failed schedule edit no longer replaces the form with an error screen, and a project script rename no longer keeps edits after Cancel ([#761](https://github.com/ait-app/ait/pull/761)).
- The agent status file is written far less often: the record for every Agent is kept in memory and flushed every 60 seconds, on flush and on close instead of being rewritten with an fsync on every status change, and a file left behind by a crash is recovered from the timeline ([#768](https://github.com/ait-app/ait/pull/768), ADR-288).

- Long streaming sessions no longer freeze the interface: the web stream viewport keeps its reading position while the list scrolls, resize measurements run once per animation frame instead of synchronously inside the resize and mutation observers, and row width validation rounds to whole pixels so cached heights stop churning. When the desktop renderer still hangs, the main process collects a diagnostic snapshot and force-crashes it to bring the window back after repeated unresponsive events ([#770](https://github.com/ait-app/ait/pull/770), [#772](https://github.com/ait-app/ait/pull/772)).
- Opening a new session no longer freezes the interface while the provider's native process starts: creating an Agent and creating a Workspace with its first Agent are admitted immediately and completed in the background, so workspace lists, directory reads and provider queries stay responsive during native startup, and an interrupted creation still settles its receipt ([#770](https://github.com/ait-app/ait/pull/770)).

## 0.2.16 - 2026-11-18

- Long streaming sessions no longer freeze the interface: the web stream viewport's scroll
  reconciliation is convergence-guarded, resize measurements run once per animation frame
  instead of synchronously inside ResizeObserver and MutationObserver callbacks, and row
  width validation rounds to whole pixels so cached heights stop churning. When the desktop
  renderer still hangs, the main process now collects a diagnostic snapshot (URL, process
  metrics) and force-crashes the renderer to recover the window after repeated
  unresponsive events.
- The side-question (BTW) window is now an independent floating panel: drag it by the title bar and it stops at the window edge, it opens against the right edge by default, and the input area starts collapsed behind a Follow button. Send and stop became round buttons and the window is capped at 384x420. A draft you already typed stays in place when the input is collapsed again.
- The desktop workspace browser runs in its own WebContentsView, so a page opened in the workspace browser is rendered by the new embedded surface.
- DeepSeek Harness sessions that are not running can be browsed and previewed read-only from the import sheet: the preview shows the older messages in full and in order across native page boundaries, taken from a fixed cut of the session. Previewing never creates, resumes or activates a session, and hosts without the preview method keep the previous behavior.
- The mobile input recalls a previous prompt with the arrow keys.
- Claude Code exposes its native switches as model roles: subagent, workflow, subagent-effort, small-fast, opus, sonnet, haiku and fable can be turned on and off in the provider settings. Saving them no longer flashes an error or flips the switches back, and the daemon no longer serializes every request behind a single lock, so the settings stay responsive.
- A side question that fails to send no longer reports an error while the answer is still on its way.
- A slow native provider operation no longer blocks the connection of a remote session.
- Opening a new session no longer freezes the interface while the provider's native process starts: creating an Agent and creating a Workspace with its first Agent are admitted immediately and completed in the background, so workspace lists, directory reads and provider queries stay responsive during native startup, and an interrupted creation still settles its receipt.
- OMP slash commands answer with a command card instead of assistant text: the reply is shown as a tool call that can be expanded, the command is not written to the provider, and it no longer interrupts a running turn.
- TODO cards keep the same spacing on all four sides.
- The mobile app keeps the projections it already has while the host is briefly out of date, instead of dropping them.

## 0.2.15 - 2026-11-17

- An experimental Workspace notebook tab lets a workspace keep shared notes and TODOs in `.ait-notebook.md`, with live collaboration between the people who have it. Guests who only have the file see a read-only view, and a conflicting write is shown instead of being applied over someone else's change.
- The MiniMax `ask_user` questionnaire is shown as a question form instead of raw JSON: the options and their descriptions, whether one or many can be chosen, the recommended option and the waiting-for-answer state.
- Agent profiles open in their own settings page instead of a popup sheet, and editing a profile offers an explicit "Leave unchanged" choice for the model, mode and thinking level. A stored value the host no longer offers is shown as unresolved and is kept when you save, so fields written by a newer client survive the edit.
- Claude turns no longer fail with an "IdempotencyConflict" when a streamed block and the assistant snapshot number their blocks differently, and a rejected runtime event now keeps its error code in the failure notice instead of showing a generic provider error.
- The TODO list is shown correctly in more situations: the Claude task list no longer gains phantom "task added" capsules after every update, a Codex plan that returns to an earlier state no longer shows a stale step after a restart, and inserting or reordering a task in a list without ids no longer reports the moved tasks as newly added.
- A QQ group message that only carries the author's id is accepted again, so Bot replies reach groups that send the legacy shape.

## 0.2.14 - 2026-11-16

- A schedule that runs a new Agent each time now has an explicit "After each run" choice: keep the session in the Workspace so you can keep talking after the task finishes, or archive it (default). The choice is kept when the schedule is edited, when the execution target changes, and for older records that never set it.
- The MiniMax provider answers the questionnaires of its native session: Ait's question form shows the choices, multi-select answers and custom values, and the answer is validated and sent back to the provider.
- A recovered Agent is no longer reported as idle while it is still being admitted. The background recovery path now applies the same admission fence as foreground requests, so the wait for a recovered Agent no longer ends early or flakes.
- The host monitor in the sidebar is now one compact row: a status dot, the host name, CPU, the network up/down rates and memory. The "Workspace host / Pinned host / Host offline" label, the trailing chevron and the mini progress bars are gone; an offline host reads as a muted dot with "—" values, and the pin/follow state stays in the details panel.

## 0.2.13 - 2026-11-15

- Workspace rows in the status-grouped sidebar offer Share and "Open in file manager", as rows grouped by project already did.
- A project folder opened from the desktop shell that cannot be added now shows an error instead of failing silently.
- Creating or editing a schedule no longer changes the isolation choice the new-workspace form remembers.
- Ait agent tool calls in a conversation show the target agent's title, and their details list "Internal" next to "Notify on finish".
- An agent tab shows "Agent not found" only when the agent is missing; other load failures show the error with Retry.
- A desktop update that fails to download or install shows the failure with Retry instead of "Up to date".
- A failed copy in the file explorer shows an error, and the copy buttons in the workspace hover card and Bot webhook setup return to their idle state after a moment.
- Text that appeared in English under every language is now translated, including the workspace screen, the new-workspace form, the pull request panel, the terminal and sidebar menus. About 1,600 mistranslated strings, mostly Arabic, Spanish and French, are corrected.
- Configuration that would grow past the size its own reader accepts is now refused instead of being written as a file that can no longer be loaded: a daemon `config.json` beyond 4 MiB, a project `ait.json` beyond 4 MiB, and a registry file beyond 32 MiB. Writing a project `ait.json` keeps the mode the file already had, so a shared checkout stays readable.
- One schedule whose occurrence cannot be saved no longer holds back every other schedule; the others keep running.
- A hub download the peer already completed is reported as done instead of as cancelled.
- A provider that exits right after its last frame no longer loses that frame: the frame is delivered and the closed stream is reported as closed instead of as a protocol error.
- Resuming an ACP session that answers with another session id is rejected instead of addressing a session the agent does not have.
- Reading the DeepSeek Harness environment skips a variable that is not valid Unicode instead of aborting the session, and its summary commands now end with the client's deadline instead of waiting for a wedged native process.
- Test feature: the Workspace Bot can look up its own records by id instead of guessing: a task's full request and report history, an earlier turn of a conversation, a notification's full text, the agent behind a task, and in your Ait conversation what happened in its other chats, such as a task handed over in Telegram. Long text in the Bot's overview and wake-ups is cut short with a pointer to the whole of it. Each external chat can read only itself and the tasks it started, and can see, direct or stop only the agents of those tasks, as can the agents it starts, so one person's conversation and results never reach another's chat; the Workspace memory, schedules, terminals and scripts stay shared by all chats. Agents working on a task can read that task, including what the other agents on it reported. The Bot tab can show the Bot's conversations in other channels read-only, to the owner and to guests (guests could already read them through the Host API). The Host daemon must be upgraded.

## 0.2.12 - 2026-11-14

0.2.11 was tagged but never released, so its changes ship in 0.2.12.

- The Task overview keeps its search box visible, and the task count heading opens the filters. It shows the active Host and project scope, such as "mba.local / ait 12 tasks", and the filter icon is highlighted while any filter or sort is set.
- Usage history shows reported tokens and costs without the "≥" lower-bound marker, and large numbers use K, M and B in every language, such as `12.3K` or `2.5B`.
- When an Agent turn finishes or fails, the Host refreshes that checkout's status, at most once a minute per directory, so the Changes panel switches between uncommitted changes and the base comparison without a manual refresh.
- Provider task lists appear as a `TODO 1/3` capsule above the input, opening a shared task card with phases, numbering and status. Claude, Codex, OMP, Pi, DeepSeek Harness, OpenCode and ACP agents use the same view, and the current list survives reloads and scrolling back through history.
- Messages Ait sends on your behalf, such as schedule and heartbeat runs and Bot instructions or wake notifications, show their origin instead of raw tags, and schedule prompts can no longer break out of their envelope.
- The workspace sidebar no longer spins forever because of child agents left marked as running by a closed session.
- Oh My Pi model roles come from the installed OMP's live profile, and only assignments that the live catalog resolves are accepted.
- Test feature: Workspace Bots can connect to international Lark through manual setup in Bot settings, separately from China's Feishu.

- Manage named model presets in Provider settings and select them below the default models in the model picker when the Provider supports model roles. A preset applies its model, thinking level and complete role assignments together, preserving permissions and tools. Oh My Pi uses its native preset library, with project overrides kept read-only; other Providers store presets in Ait. Unavailable models remain editable in settings and cannot be applied by mistake. The Host daemon must be upgraded.
- `/btw` opens an independent floating conversation above the main input with streamed answers, continued follow-ups, saved history and separate cancellation. The window follows the input's height and stays clear of it. Expand a settled side conversation into a full session draft with its frozen parent context and question/answer history, then continue working there. Main and side conversations run independently through a shared provider interface; support depends on the installed provider adapter and runtime. The Host daemon must be upgraded.
- Mathematical formulas render in the shared Markdown engine, including BTW windows and expanded conversations. Web and desktop use local MathML with Ait theme sizing and colors; native apps need a new build to enable the math module.

- Test feature: the Workspace Bot keeps a list of tasks. Every agent the Bot starts belongs to a task, and agents report progress, report when they are blocked on you, and report when they are done or give up. The Bot no longer waits inside a turn for long-running work: it hands the work to an agent, tells you it has started and ends its turn, then wakes in the same conversation when an agent finishes, fails, needs permission or reports, and closes the task after telling you the result. In the Bot tab, a Tasks button above the message box shows how many tasks are open and how many are waiting on you. It lists them with tasks waiting on you first, why each one waits, its agents and the latest report, and shows recently closed tasks on request. Opening a task shows the request, the full report history and the outcome; the Host owner can mark it done, cancel it or reopen it, and guests can only read it. Workspace updates that belong to a task link to it. A Bot keeps at most 32 open tasks and the 64 most recently closed; at the limit, tasks whose agents are all archived are closed automatically before a new one opens. Giving an agent more work reopens its task, and an agent that reports its result and then ends its turn wakes the Bot once, not twice. Claude agents send their reports without asking for approval; a Codex agent in a mode that asks before using tools, and agents on other providers, may ask you to approve the report first. Closing a task does not stop its agents. The Host daemon must be upgraded; once an agent has reported on a task, downgrading to 0.2.10 or earlier means removing the Bot data.

- Opening a model picker, the profile editor, a schedule form or provider settings now refreshes that Host's model catalog in the background, sharing one refresh across every open picker instead of re-querying per picker. Providers already being discovered are not refreshed again. If discovery fails, the last usable models stay selectable with a visible error and retry, and remembered model/mode/thinking choices are kept instead of being silently replaced. Host changes, same-client reconnects and working-directory changes fence late refresh results. This changes internal UI refresh/open callbacks and their consumers; public SDK, daemon protocol, saved configuration and native provider interfaces are unchanged.
- Agent profiles now open in their own settings page instead of a popup sheet: the profile list navigates to a nested create/edit route with the usual Back navigation on compact screens, and the model picker keeps only quick-apply plus a shortcut to manage profiles. Editing a profile offers an explicit "Leave unchanged" option for model, mode and thinking, so unspecified fields stay unspecified instead of silently taking the host's defaults. A stored model, mode or thinking level that the host no longer offers is shown as unresolved in the list and the editor and is preserved on save; fields written by a newer client survive edits by this one. Saved profile configuration and the daemon protocol are unchanged, so older hosts keep their existing unsupported/unavailable states.

- Building the desktop app from source: the daemon binary override is now `AITD_BIN`. `AIT_SERVER_BIN` is still read until 2027-05-14; "Ait server" now names the separate server project.

## 0.2.10 - 2026-11-12

- Test feature: Workspace notifications wake the Workspace Bot. When an Agent it started finishes, fails or waits for permission, or one of its schedule runs settles, the Bot answers in the conversation that asked for the work, such as the Telegram chat. Updates for one conversation are grouped, limited to 12 wake turns per hour, and the Bot may stay silent. Bot settings add a Notifications card to choose between the Bot's own work (default) and every Workspace notification, with a recent list showing why any were skipped. Paused Bots and Workspaces without a Bot make no model calls.
- Keep Claude Code background tasks marked as background across restarts and task updates, and stop their output from opening phantom new turns. Cancelling a Claude session still ends its background tasks.
- Show a quick merge button beside the pull request or merge request action whenever a direct merge is allowed, for both GitHub and GitLab; squash, merge and rebase stay in the menu. A pull request already in GitHub's merge queue shows its queue status.
- Task overview polish: long permission summaries wrap inside the card and stop after three lines, the details panel matches the cards' styling and no longer repeats a project name that equals the workspace name, and the details header lines up with the toolbar.
- The sidebar no longer shows a workspace as still being created after the Host has reported it finished.
- Web and desktop tooltips are removed as soon as they close instead of waiting for an exit animation, which could leave small grey shapes behind. Tooltips on the web no longer fade.
- Test feature: Telegram Bot replies include the quoted passage or the replied-to message, or its media caption, so the agent sees what a reply refers to.
- Stable releases attach the Google-signed Android APK: the release check now reads every certificate `apksigner` reports instead of matching its signer labels.
- Native apps display host CPU and memory statistics correctly with React Native’s cancellation signals.

- Native apps keep the current page and task details when folding or unfolding a device, keep conversations readable beside side panels, prevent messages from showing through the chat header, and keep dropdown options readable and clear of the keyboard.

- Build: the enabled React Compiler now skips `packages/protocol` sources (schemas and generated validators contain no React components), so desktop startup and protocol hot reload no longer pay for compiling their large control-flow graphs. Windows and POSIX paths are both normalized; application components are still compiled.

- Add `npm run package:daemon -- linux|mac VERSION BINARY DEST [--dev LABEL]` as an alias for the existing `node scripts/release-assets.mjs daemon` standalone-daemon archive command; no new packaging path.

- Test feature: a Workspace Bot now reports back on its own. When an agent it started finishes, fails or waits for permission, or a schedule it created runs, the Bot wakes and replies in the conversation that started the work, so a task handed over in Telegram reports back in Telegram. Updates arriving close together are combined into one turn, a conversation wakes at most 12 times an hour, the Bot is not woken again for an agent it already checked in that conversation, and it stays quiet when there is nothing worth saying. A wake-up cut short by a daemon restart runs again after the restart. In the Bot tab these turns show what happened, with links to the agent or schedule, instead of a user message. Settings can widen the wake-ups to every agent, schedule and terminal event in the workspace, which uses more model calls, and list recent notifications, including ones that were not delivered. The Host daemon must be upgraded. Once a workspace has had any activity on the new daemon, older daemons generally cannot load its Bot data, so downgrading means removing the Bot data.

- OMP sessions can now assign its native model roles (director, worker and the rest of the installed profile) from a catalog read out of OMP's own metadata instead of a fixed table. Assignments ride a private `--config` overlay, an assignment change relaunches the process, and inheriting a role writes no file. A new assignment the live catalog cannot resolve is rejected rather than stored.

- Desktop passes provider launch overrides (`AIT_SERVER_CODEX_BIN`, `AIT_SERVER_CLAUDE_BIN`, `AIT_SERVER_ANTIGRAVITY_BIN`, `AIT_SERVER_OPENCODE_BIN`, `AIT_SERVER_DEEPSEEK_HARNESS_BIN`, `AIT_SERVER_PI_BIN`, `AIT_SERVER_OMP_BIN`, `AIT_SERVER_MINIMAX_CODE_BIN`, plus `AIT_SERVER_DEEPSEEK_HARNESS_PROFILE` and `AIT_SERVER_DEEPSEEK_HARNESS_TRANSPORT`) through to its built-in daemon instead of stripping them. All other `AIT_SERVER_*` settings stay isolated to the desktop runtime.
- Bold text in Chinese, Japanese and Korean now renders as bold when the `**` sits next to punctuation, such as `**…。**后文` or `种**“…”**只`, instead of showing the asterisks.
- A command approval in a conversation shows the command and its working directory instead of the raw request, and the primary choice is highlighted. Requests that carry arguments Ait does not recognize still show the full input.
- Error text is readable in light themes; it used a pale red meant for dark surfaces. History rows keep their title in a narrow pane, such as a foldable's inner screen or a small window, and the History empty state and the turn duration label follow the app language.

## 0.2.9 - 2026-11-12

- Rewrite the Oh My Pi (OMP) Provider to run one `omp --mode rpc-ui` process per session and use OMP's native RPC directly, matching real OMP 18.18.8. Tool approvals offer OMP's scope options, questions use OMP's form, and `/compact`, `/autocompact`, `/handoff`, `/steer` and `/follow-up` are built in. History, session listing, background subagent transcripts and usage all come from OMP. Resuming a session whose saved model is no longer available now fails instead of switching models.
- Remove the `aitd omp-acp` subcommand along with the OMP ACP bridge. External ACP clients that started OMP through it need another entry point.
- Sandboxed workspaces can no longer modify OMP's config, models, MCP and `.env` files, its extensions, hooks, tools and plugins, or its native addon.
- Stable releases attach the Google-signed Android APK again: the release check now accepts the key-rotation signatures Google Play uses for this app.

## 0.2.8 - 2026-11-11

- Show a Host resource monitor at the bottom of the sidebar: a CPU and memory summary that opens to Host status, recent history, disk capacity and upload and download speeds. It follows the current workspace's Host or can be pinned to one, keeps the last sample time when a Host is offline, and stops refreshing while hidden. The Host daemon must be upgraded; workspace and project share guests see a permission notice instead.
- Act on Task overview cards directly: approve, stop, mark as reviewed, archive or open the conversation without opening the details, and answer questions through the existing form. The toolbar fits on one row, desktop columns can collapse, phones use status tabs with counts, and failed tasks move to To review.
- Settle observed OpenCode subagents from OpenCode's saved final state, so finished or failed children are no longer shown as canceled when the parent closes. While such a child is running, the subagent list refreshes every 15 seconds to catch missed completion events.
- Test feature: Telegram Bot channels react with 👀 when a message is accepted, edit a single reply as the answer grows instead of sending separate messages, and render Markdown through Telegram's HTML mode. A warning appears when group access is on but Telegram Privacy Mode keeps ordinary mentions from reaching the bot.
- Show pull requests for workspace branches that were pushed under a different remote name, such as `git push -u origin HEAD:refs/heads/fix/...`, in the sidebar and PR panel, including merge actions. Branches pushed without an upstream are still not recognized.
- Test feature: QQ Bot channels with group chats enabled now also receive ordinary group messages when the group grants full message access, not only messages that mention the bot. They pass through the same sender allowlist and pairing.
- Stable releases now attach a Google-signed Android APK, `Ait-VERSION-android.apk`, to the GitHub Release. It shares the Google Play signing key, so it installs over the Play version and vice versa; 0.1.x GitHub APKs used a different key and must be uninstalled first.
- Add a per-Host usage ledger. Each daemon records its provider calls and, where the provider reports them, token usage per model request in `agents/usage.sqlite3`, and the Usage dialog has a new History tab (24 hours, 7 days or 30 days) that adds all connected Hosts together and shows the totals by provider and model or by day; unreachable Hosts are listed separately, and a Host's settings page shows its 30-day totals. Providers that do not report usage (OpenCode, ACP, DeepSeek, and summary calls) show call counts only, and figures that may be incomplete are marked "≥". Call details are kept for 90 days and daily totals indefinitely; prompts, outputs, file paths and credentials are never recorded and the data stays on the Host. The Host daemon must be upgraded for its history to appear.

## 0.2.7 - 2026-11-11

- DeepSeek Harness: browse and preview inactive native session history read-only from the import sheet, with complete, chronologically ordered older messages across native-page boundaries on a fixed cut. Reopening takes a fresh snapshot; unfinished-turn status is resolved at that cut, never guessed from the displayed page. Previewing never creates, resumes or activates a native session, and the import flow is unchanged. Hosts without the preview method keep the previous behavior; only providers that advertise read-only preview show the preview action.
- Add a Task overview, opened from the sidebar or the command center, that sorts agents from every connected Host into Needs attention, Running, To review and Done. Filter by Host or project, search titles, projects and models, and from a task's details answer permission requests, stop it, mark it as reviewed, archive it or open its conversation. Subtasks are grouped under their parent, and actions are unavailable while the Host is offline.
- New schedules start from a template gallery: test run and repair, PR risk review, topic briefing, weekly workspace recap and documentation check. A template fills in the name, prompt and timing, which stay editable, and the form is split into "Content & timing" and "Execution & limits". Templates are written in English, Chinese, Japanese and Korean; other interface languages show the English text.
- Test feature: add a Webhook channel to a Workspace Bot. Ait Hub issues an HTTPS address and a secret that is shown only once; other systems post text to the address, then fetch the reply (optionally waiting up to 30 seconds) or receive it at a callback URL. The Host must be connected to an Ait Hub that supports webhooks, otherwise creation shows the reason it failed. Only the final text reply is returned, without progress updates or approvals in the conversation.
- After a Webhook channel has been created, older daemons cannot load the Bot catalog, even if the channel was deleted, and clients that have not been upgraded cannot read a channel list containing it.

## 0.2.6 - 2026-11-10

- Keep a record of each workspace script run, with bounded output, starting commit and dirty state, duration, exit code and result. Records are held in memory and are lost when the daemon restarts or the workspace is archived. New MCP tools `get_workspace_script_run` and `wait_for_workspace_script` read them.
- Scripts that declare `"acceptsArgs": true` in `ait.json` can take arguments, passed as positional parameters. Archiving a workspace that removes an Ait-owned worktree now runs `teardown` first; a failing teardown logs a warning and the worktree is still removed.
- OpenCode, Pi and DSH native agents can use Ait orchestration tools and accept user-configured MCP servers (HTTP and absolute-path stdio). An `ait` entry in a user's own Pi `mcp.json` takes precedence over the injected one, including a Bot's scoped credentials.
- Remove the legacy `paseo` tool name aliases. Commands still receive both `AIT_*` and `PASEO_*` environment variables.
- Test feature: Bots keep every user-visible assistant message from a turn, while provider-internal records stay filtered out.
- Fix chat timeline gaps and duplicates after switching tabs, sessions freezing after an event from another epoch, and thinking indicators that stayed on after a turn ended.
- Fix duplicated text and attachments after a failed send, attachments lost when editing a queued message, and uploaded files dropped when a multi-file upload failed partway. Slash commands that run immediately now clear the input only after they succeed.
- Pages in the workspace embedded browser can no longer use the camera or microphone or read the clipboard. Writing to the clipboard and fullscreen still work, and dictation in the main window is unaffected.
- Desktop: a temporarily unavailable keychain no longer signs you out permanently, a damaged config file no longer breaks reads, and an adopted daemon restarts after it exits.
- Shortcut recording now follows the typed key, so shortcuts work on non-QWERTY layouts. Shortcuts already recorded on those layouts need to be recorded again.
- Opening Settings no longer checks for updates every time: a channel checked within the last 30 minutes is skipped, and manual checks are unaffected.
- Show a loading indicator during manual sidebar refresh, add pull-to-refresh to the native sidebar list, and fully translate schedule text in Russian, Arabic, Spanish, French, Brazilian Portuguese, Japanese and Korean.

## 0.2.5 - 2026-11-09

- Open a workspace in its own window from the workspace menus, with independent navigation, tabs and layout. If two windows edit the same draft at once, the last save wins.
- Pin sidebar project groups to the top and keep pinned sessions at the front of their group.
- Add sandboxed worktrees on Linux through bubblewrap 0.8.0 or later, restricting writes while reads and network access stay open. The deb, rpm and Arch packages declare the dependency; AppImage, tar.gz and standalone daemon installs need bubblewrap installed separately, and the host must allow unprivileged user namespaces. Sandboxed Claude sessions keep their global settings in `~/.claude/.claude.json`, copied from `~/.claude.json` on first use and not synced back.
- Test feature: connect Workspace Bots from the Bot tab with Feishu or WeChat QR scan, QQ QR scan or manual entry, guided Telegram pairing, and iMessage through Photon Beta. Secrets entered here are stored in plain text in the daemon data directory with owner-only file permissions, and iMessage content passes through Photon's cloud service.
- After a WeChat, QQ or iMessage channel has been created, older daemons cannot load the Bot catalog and may fail to start, even if the channel was deleted. Roll back only by restoring a `<data>/workspace-bots` backup taken before the channel was created, or by giving up that Bot data. Clients that have not been upgraded cannot read a channel list containing these types.

## 0.2.4 - 2026-11-09

- Keep chat history and subscriptions loading while a slow provider usage lookup is still running. The host daemon must be upgraded for connected clients to benefit.
- Allow one Cron tab per workspace. Launching Cron again reveals the open tab and keeps its current view, and saved layouts with several Cron tabs keep only the first. Bot tabs follow the same one-per-workspace rule.
- Simplify the Cron list: the header is gone, a single New button sits at the end of the list, and the list shows at most 20 crons per page with Previous and Next.

## 0.2.3 - 2026-11-08

- Bot chat now matches the session page, with separate prompt and reply messages and Stop and New conversation in the composer. The Bot's internal session opens read-only from a "Bot session" subagent pill.
- Simplify Bot permissions to one mode per provider plus "Not allowed". A saved profile with several modes for a provider keeps only the first, and a Bot-created schedule stored with another mode is refused at run time until it is changed. Bots can no longer create workspaces or worktrees through Ait MCP; worktrees they already recorded stay in scope.
- Share a project from a chosen Host when it exists on several Hosts.
- Show the five most recently active workspaces per sidebar project, with "Show more" revealing up to ten more at a time.
- Share Host usage data across the daemon with a global cache and background refresh, and add a "Force refresh" button to AIT usage.
- Restore correct colors in retained UI, including chat message content, after the system theme changes.
- Keep Pi sessions and native history consistent after a prompt admission failure, without automatically resending input.

## 0.2.2 - 2026-11-08

- Fix tiny terminal glyphs under Electron 45.2.3: the WebGL renderer now draws regular, bold and italic text with the configured font size and monospace family.
- Show "renewal pending" for Claude usage when the stored access token has expired but a valid refresh token remains, instead of asking to run `claude /login`; the CLI renews the token on its next run.

## 0.2.1 - 2026-11-08

- Add Pi slash commands and extension notifications through its native provider integration.
- Consolidate online sessions with Hub leases, credit-based flow control and on-demand bulk download connections. New clients require a center that declares the complete Hub feature set; older centers now produce an explicit compatibility error. Connections to older Hosts remain supported through their advertised capabilities.
- Speed up desktop restarts by avoiding unchanged observed-Agent registry writes, resolving login-shell environment asynchronously and prestarting the built-in daemon while the interface loads.
- Prefer the macOS Keychain for Claude usage credentials in the default configuration directory, with the credentials file as fallback; custom CLAUDE_CONFIG_DIR behavior is unchanged.
- Sort sidebar projects by their most recent session activity and redirect signed-out browser clients to account login.
- Upgrade Electron to 45.2.3 and make completed Git commands tolerate bounded trailing stderr diagnostics.

## 0.2.0 - 2026-11-07

- Align daemon command help, errors, desktop version checks and service examples with the packaged `aitd` executable name; standalone archive filenames stay unchanged.
- Use `~/.ait` for new installations. Without an explicit data directory, reuse the first existing directory in this order: `~/.ait`, `~/.ait-server-desktop`, `~/.ait-server`; existing directories are not moved or renamed. If both legacy directories exist, pin `--data-dir` to keep using a specific one.
- Separate manual development builds from CI checks. PR and main CI run checks; development installers use the manual Dev Build workflow, while version tags continue to produce official Release Drafts.

## 0.1.31 - 2026-11-06

- Let a Workspace Bot manage its Workspace within the permissions you grant: it can start and prompt Agents, manage schedules, and optionally run scripts, terminals and worktrees through scoped Ait MCP credentials, with a per-provider mode cap. The setup wizard and settings add permission groups and mode caps.
- Existing Bots upgrade with the default groups but an empty mode cap, so configure modes in Bot settings before the Bot can start Agents.
- Bot models from providers other than Codex and Claude degrade by capability (instructions prepended to each input, default native mode, no preapproved tools) and settings describe the difference. Agents that can run commands can still read local daemon credentials, as the settings warning explains.
- Add opt-in sandboxed worktrees on macOS through MCP, restricting supported Provider processes to writes in the worktree and required runtime paths while leaving reads and network access unchanged.
- Fail closed for unsupported platforms and Providers; document the write-confinement limitations and the loss of enforcement when downgrading to older daemons.

## 0.1.30 - 2026-11-05

- Rebuilt on 2026-11-06 with the matching Workspace Bot v2 client and live GitHub clone progress.
- Add the Workspace Bot tab for `workspace-bots-v2` hosts: one Bot tab per Workspace with a setup wizard, chat, and settings for model, pause and resume, memory, Telegram and Feishu channels, and removal. It remains behind the experimental features setting, and guests get read-only access.
- Migrate existing Bot tabs automatically: saved per-Bot tabs collapse into a single Bot tab per pane.
- Breaking: Workspace Bots are now one manager Bot per Workspace, addressed by `workspaceId` through the `workspace-bots-v2` interface (replacing `workspace-bots-v1`; `bot.create`, `bot.list`, `bot.archive` and `bot.permission.resolve` are removed). Existing Bots, Channels, and history from earlier versions are discarded at startup.
- Store Bot memory under the daemon data directory instead of the workspace; archiving a workspace deletes it, removing a Bot keeps it, and a missing workspace directory pauses the Bot until resumed.
- Rename the packaged daemon executable to `aitd`, both in desktop resources and standalone archives. Update existing service commands and scripts when upgrading from `ait-daemon`; archive filenames stay the same.
- Hide cached workspaces for unavailable online hosts in the sidebar while preserving pinned host filters.
- Consolidate CI jobs and keep nightly publication gated on all configured checks.

## 0.1.29 - 2026-11-05

- Improve connection recovery and release desktop transports when windows close or reload.
- Preserve drafts, queued messages, workspace creation intent, and host-specific session state across retries.
- Harden guest access, share revocation, workspace persistence, Git operations, and resource cleanup.
- Fix scheduling edge cases, bot queue recovery, native provider cancellation, and resumed session history.
- Bound large provider payloads and permission previews while preserving complete native approval input.
- Align Agent tool names with the ait namespace while retaining compatibility with older transcripts.
- Fix terminal keyboard handling, editor saves, downloads, and browser lifecycle issues.
- Restore iOS notification tap callbacks and keep host synchronization buttons stable during background refresh.

## 0.1.28 - 2026-11-04

- Apply Pi reasoning preferences before prompts and keep provider controls consistent with native sessions.
- Keep shared-resource sessions consistent across browser and desktop clients.
- Improve daemon recovery, host publication, guest access scopes, and shared-resource cleanup.
- Fix schedule editing, background-task access, sidebar press feedback, and transient notices.
- Synchronize iOS native versions and the local CocoaPods lockfile for subsequent Xcode Cloud builds.

## 0.1.25 - 2026-11-01

- Keep the existing daemon running when a readiness probe fails, and reconnect to the same process after recovery.
- Simplify schedules and shared-resource lists, improve agent history fallback, and clarify loading states.
- Keep sidebar rows stable when shortcut badges appear on hover.
- Use a gentler loading indicator while reconnecting to the online service.
- Clarify Chinese wording for host sharing, local connections, and session states.

## 0.1.24 - 2026-11-01

- Share workspaces, projects, or entire hosts with group members through Hub guest sessions, with scoped access, revocation, and recovery.
- Fix shared project/workspace directories remaining in a loading state, and organize sharing, host navigation, and account login on the home page.
- Restore native and nested subagent lists; improve OpenCode subagent state, history recovery, and live updates.
- Handle Codex child-agent completion notifications without interrupting the parent session.
- Correct provider execution ownership and public API contracts, improve Pi availability/version diagnostics, and mark Claude sessions launched by Ait.
- Fix macOS sidebar and home-page buttons being blocked by window drag regions.

## 0.1.23 - 2026-10-30

- Use Hub for online business sessions across clients and hosts, while keeping dedicated file downloads on Relay. Hub support is now required for online sessions.
- Automatically connect the daemon's orchestration MCP to supported agent sessions, and add Unix socket listeners for MCP.
- Unify workspace ordering in the sidebar and remove drag sorting; improve internal transport URL compatibility in browsers.
- Hide Claude's injected subagent hand-back records and display returned reports as messages; discover DSH through npm configuration.
- Connect Vim write commands to file saving and filter silent PCM frames in realtime voice input and output.
- Simplify Rust asynchronous interfaces with async-trait.

## 0.1.22 - 2026-10-29

- Let the daemon own machine authorization, node registration and independent Hub/Relay connections, so publishing continues when the desktop account client exits. Direct daemon startup now uses the same lifecycle; remove the former `--headless` flag from startup scripts.
- Reuse the daemon's private local API token across restarts, while honoring an explicit environment override, and simplify connection status and disconnect controls.
- Automatically distribute bundled orchestration skills to supported coding agents.
- Fix OMP interaction blocking and multiline input, and preserve MiniMax model selection when creating sessions.
- Add browser confirmation to account deletion and synchronize authorization regression tests with the daemon-owned lifecycle.

## 0.1.21 - 2026-10-28

- Add MiniMax Code through its native ACP interface.
- Add account deletion and a unified account center entry to online-service settings.
- Allow Codex child agents to send messages back to their parent session.

## 0.1.20 - 2026-10-27

- Preserve Codex native protocol behavior across session configuration, approvals, commands, background events, subagents, terminal state and rewind.
- Fix OpenCode cancellation blocking and reconcile stale OpenCode/OMP running states; normalize OMP output and group thinking by turn.
- Improve Antigravity native-session resume and history projection, including tool, subagent and interrupted-turn handling.
- Restore provider model-discovery snapshots and clear stale workspace-sidebar highlights.
- Keep workspace.list metadata within the relay record limit and retain useful DeepSeek Host transport-failure evidence.
- Fix iOS background notification registration and notification-center delivery in source; mobile binaries are not included in this desktop release.

## 0.1.19 - 2026-10-26

- Project large Codex native histories incrementally page by page, preserving load errors and preventing failed or cancelled history loads from admitting new messages.
- Record realtime voice close sources and media-exit reasons to make provider shutdowns and transport failures easier to diagnose.
- Extract embedded Android R8 mappings directly to disk and validate them as a stream, avoiding the 64 MiB output limit in Play release collection.

## 0.1.18 - 2026-10-25

- Relay Codex native realtime voice through the daemon and keep voice transcripts, turn membership and restored session history consistent.
- Start voice sessions from new-workspace drafts and handle audio interruption, playback and capability selection across clients.
- Bridge the official Oh My Pi ACP interface and generic plugins, including session configuration, permissions, history and subagent events.
- Unify the online-service settings layout and improve translated speed, Host and usage controls.
- Give nightly and local/AUR source builds date-and-commit identities while keeping stable release versions unchanged.

## 0.1.17 - 2026-10-24

- Merge consecutive Thinking blocks into a single presentation group.
- Scope workspace creation keys to the submitted intent, keeping retries stable without conflating different requests.
- Isolate model-selector provider loading state from unrelated provider queries.
- Discover Oh My Pi model capabilities and improve agent control icons, labels and localization.
- Extend Codex provider requests to a 20-second timeout.
- Remove Pi's ineffective synthetic permission mode while preserving compatibility with saved defaults.
- Package the hosted browser client as a standalone image served at the site root, and remove its management tab.

## 0.1.16 - 2026-10-24

- Add Windows x64 installers and ZIP packages for connecting to remote hosts, without a bundled daemon.
- Route workspace browser traffic through the selected workspace daemon and improve remote browser profile handling.
- Show the account login name and expiry date, and keep saved hosts scoped to the signed-in account.
- Handle missing upstream branches when creating workspaces and preserve actionable creation errors.
- Preserve native provider failure details and guard Antigravity background calls with cached authentication.
- Render Claude background task notifications as tool rows, improve Chinese translations, and adapt branding to light and dark themes.

## 0.1.15 - 2026-10-22

- Add the Oh My Pi native RPC provider, including session history, approvals, streaming and subagent events.
- Add resumable account Hub connections, Host event publication and desktop account access, with legacy relay fallback when the service lacks Hub support.
- Keep uploaded filenames in Chinese and other Unicode scripts intact.
- Follow OpenCode sessions after session_move and support Claude native history files up to 128 MiB.
- Size the desktop model picker to its provider rows, fix web tooltip trigger measurement and keep the first message below the floating header.

## 0.1.14 - 2026-10-21

- Restore interrupted Codex turns after out-of-memory restarts and preserve concrete upstream failure details in diagnostics.
- Reduce OpenCode model-catalog cold starts, probe readiness before starting turns, and restore stalled sessions without duplicating work.
- Preserve Pi project identity and user-image history when discovering, importing and resuming native sessions.
- Accept void DeepSeek Harness event acknowledgements and keep completion delivery consistent.
- Add daemon-backed native push delivery and local notification settings; iOS and Android store builds remain separate from this desktop release.
- Move provider behavior scenarios into their owning crate and keep daemon tests focused on host integration.

## 0.1.13 - 2026-10-20

- Keep dialogs, popovers and menus outside desktop window drag regions so their controls remain clickable.
- Queue relay event bursts behind renderer acknowledgements to preserve ordering and avoid flooding the desktop renderer.
- Import Pi native sessions and preserve compatible session history when resuming agent conversations.
- Align workspace splits with supported platforms, share native terminal input and keep bottom sheet actions visible.
- Correct native diff status labels and iOS build configuration; mobile store releases remain separate.
- Require an explicit workflow option to include Android APK builds in a desktop release.

## 0.1.12 - 2026-10-20

- Prevent native startup crashes by guarding xterm browser detection and installing navigator, crypto and screen orientation polyfills before other application modules load.
- Adopt the iOS Scene lifecycle for Xcode 27 builds, preserving app links, foreground recovery and paste input initialization.
- Remove the standalone GitHub Actions APK workflow; Google Play AAB and iOS TestFlight releases remain separate from desktop publishing.

## 0.1.11 - 2026-10-20

- Roll back the diagnostics and restart-recovery changes from PR #381 after an iOS startup regression. Restore the previous client error handling, SDK diagnostic logging, Codex failure classification and daemon session startup behavior.
- Remove global startup error collection, unified diagnostic copying/export, native Codex error details and automatic interrupted-turn recovery. Preserve later independent Markdown, panel editing, usage and setup observation improvements.
- This release distributes desktop clients and standalone daemons; the iOS startup fix requires a separately requested mobile build.

## 0.1.10 - 2026-10-20

- Unify Markdown rendering across clients, improve image and file link handling, and preserve chat search, code highlighting, copying and Mermaid diagrams.
- Improve long prompt editing, draft retention, review comments, mobile panels, workspace Scripts and Command Center ranking.
- Preserve complete chat history during catch-up, avoid unrelated cache invalidation, and improve wide-character terminal selection and scroll behavior.
- Keep account-scoped last successful usage values when refresh fails, and subscribe to detailed setup logs only while their workspace panel is visible.
- Fix Git diffs and discard for quoted paths and renamed files; explain schedule edits blocked by running tasks.
- Record background errors without disruptive toasts, open the Ait website by default in the browser pane, and add Linux window and closed-console fallbacks.
- Publish ait-bin automatically after stable desktop releases and allow longer Google Play submission queues.

## 0.1.9 - 2026-10-19

- Recover interrupted agent sessions, preserve OpenCode history and compaction across ACP versions, and provide copyable error diagnostics with original Codex failure details.
- Improve mobile keyboard, sidebar drag, terminal and split touch handling; add camera image attachments and reconnect known hosts earlier during startup.
- Preserve host and offline records across account channel failures, fix local daemon startup races, and keep long model names and toolbar modes readable.
- Remove legacy relay and workspace service proxy URLs, align file tab path actions, fully clean untracked files on workspace reset, and keep budgeted filesystem replies below transport limits.
- Add Linux deb and rpm installers, repair native package dependencies and removal hooks, and include standalone daemon archives in nightly builds.
- Route macOS automatic updates through aitapp.cn with single-range COS downloads; existing GitHub-fed clients migrate after installing this release.

## 0.1.8 - 2026-10-18

- Add Pi 1.2+ through its native RPC interface, including model discovery, native session resume, attachments, streamed responses and tool progress.
- Keep each attached image whole, enforce exact image budgets, and restore Codex image previews across devices and session restarts.
- Resume Claude sessions using their launch directory even after a shell command changes directory; identify the Codex app-server client as Ait.
- Keep the centered composer usable with a tall keyboard and limit desktop drag exclusions to window chrome and overlays.
- Publish standalone Linux x86_64 and macOS Apple Silicon daemon archives; sign and notarize the macOS binary and build Linux against glibc 2.28.

## 0.1.7 - 2026-10-18

- Keep routable account Hosts up to date through a dedicated status channel, preserve unavailable Host records, and show only online Hosts when choosing a connection.
- Reuse a negotiated persistent Relay data tunnel for Host visits when the server supports it, with independent streams and compatibility with older servers.
- Recover stalled Relay connections when the app returns to the foreground, and avoid unnecessary fallback probes when a direct connection is available.
- Pause or resume scheduled tasks directly from the global task list, including tasks attached to existing Agents, with duplicate-action protection while requests are pending.

## 0.1.6 - 2026-10-17

- Show startup connection failures and retry immediately while preserving background recovery and shared reconnect attempts.
- Toggle Codex between Normal and Fast directly on desktop and mobile, with one Fast option and compatibility for saved priority selections and older native catalogs.
- Show bounded OpenCode ACP error explanations with sensitive-field redaction, and recover turns when a model no longer supports the saved thinking level.
- Transfer large forked chat histories in bounded chunks and compact them on the first send with the selected model, keeping recent original messages and marking omitted context when compaction is unavailable.

## 0.1.5 - 2026-10-16

- Forward loopback browser requests through the authenticated relay to the remote Workspace Host, preserving URLs, HTTP(S)/WebSocket traffic, and reconnect behavior.
- Allow OpenCode ACP cold starts and initial catalog discovery to finish without the previous 30-second cutoff, while preserving normal control-request timeouts.
- Keep the composer usable during conversation rewind by closing the menu immediately while the request completes.
- Preserve per-file paths and diffs in Codex multi-file edit cards, and hide invalid open-file targets on older cached cards.
- Share one menu highlight between pointer and keyboard navigation, respecting pointer capabilities and disabled items.
- Close open Android panels before system back navigation and route completed system edge gestures through panel navigation.
- Preserve exact project configuration revision timestamps across JSON requests, avoiding false save conflicts when the file has not changed.

## 0.1.4 - 2026-10-15

- Show native context-compaction progress, completion, and failure across Codex, Claude, OpenCode, DeepSeek Harness, and Antigravity, keeping live updates and restored history consistent.
- Refresh the selected usage Host when connections change instead of retaining the connection state from the initial render.
- Match native mobile status-bar icons to the app theme.
- Use the default HTTPS port for official services and migrate saved legacy official endpoints while preserving custom service addresses.

## 0.1.3 - 2026-10-14

- Automatically approve Codex computer-use access requests in Auto-review and Full Access while preserving explicit tool overrides and Bot permission rules.
- Limit concurrent startup Timeline reads and wait for a real session Timeline before querying the chat outline, avoiding busy queues and missing-agent errors for draft tabs.
- Keep Codex model-catalog refresh timeouts separate from turn execution failures, and validate headless identity before starting background services so failed startup releases the instance lock.
- Add a daemon MCP endpoint for external clients to manage Agents, Workspaces, terminals, scripts, schedules, heartbeats, and permissions through the existing authenticated API.
- Discover DeepSeek Harness scenario modes from native plugin presets and keep permission presets independent from the selected scenario.
- Restore Antigravity account quota windows and DeepSeek Harness balances, including official DeepSeek API-key balances with their native currency and availability.
- Preserve the initial branch in cached Workspaces so reset remains available after reopening, and remove Edit Profiles from the new-tab menu.
- Hide expansion controls for empty tool details while keeping real tool output expandable.
- Update fork prompts to use Ait branding and remove obsolete help links.

## 0.1.2 - 2026-10-13

- Accept valid large image prompts within the shared input budget; preserve original image bytes unless the request exceeds its size limits, then compress or split readable images without replacing the saved originals.
- Support OpenCode 2.0.25 and preserve long shell and large file-edit permission requests through ACP.
- Show safe Provider error explanations and persist failure notices in conversation history.
- Restore question actions after five-second response timeouts so users can retry without losing their answers.
- Deny permission requests during automated Bot turns and report the denial instead of leaving the Bot waiting for interactive approval.
- Reuse Relay TLS sessions, reduce reconnect delay, and retain native mobile account connections for two background minutes before closing them.
- Answer terminal device-attribute queries before a client subscribes, avoiding delayed fish startup.
- Detach stale pull-request associations when resetting a Workspace, clarify scheduled-task system labels, and remove the Worktree setup reminder.
- Move blocking filesystem work off the async reactor and remove a forced panic during Workspace recovery.

## 0.1.1 - 2026-10-12

- Add Workspace-owned scheduled tasks, ordered task timelines, and a unified Host → Project → Workspace creation flow with a default of one run.
- Add experimental Workspace Bots behind a default-off setting, with persistent conversations, configuration and shared memory; support Telegram and Feishu channels in the backend.
- Support unattended Linux/macOS Hosts with persistent machine authorization, credential recovery and a generated local API token.
- Keep oversized Codex MCP results from closing sessions by displaying bounded previews while preserving full values in native transcripts.
- Keep GitHub clones connected during foreground verification and prevent duplicate output in batched Read cards.
- Add correlated Relay disconnect diagnostics, remove retired protocol methods, and simplify internal module organization.

## 0.1.0 - 2026-10-11

- Publish the existing 0.0.29 functionality as the 0.1.0 stable desktop release; no additional application behavior changes are introduced in this release.
- Synchronize Rust, npm workspace, lockfile, and local Arch source-package versions to 0.1.0, with fresh desktop installers and stable-channel updater metadata.

## 0.0.29 - 2026-10-11

- Stabilize OpenCode model catalogs, retain model-specific options, and confirm model, effort, and mode changes through native ACP responses and notifications.
- Require OpenCode 2.x version 2.0.26 or newer and show an upgrade diagnostic for earlier versions while retaining OpenCode 1.x support.
- Coordinate Ait-owned OpenCode ACP initialization to reduce concurrent cold-start database contention while keeping active sessions and prompts concurrent.
- Wait for shared execution capacity after admitting bounded RPCs, preserve handshake-specific event negotiation, and add actionable, bounded, redacted RPC and schema diagnostics.
- Remove avoidable desktop notification, deleted-route, and animation warnings, plus the obsolete daemon status hint.
- Migrate the official service default and saved legacy official endpoints to aitapp.cn while preserving credentials, expiry, preferred host selection, and custom service addresses.
- Run PR quality checks without desktop packaging, and keep both platform builds and nightly publication on main.

## 0.0.28 - 2026-10-11

- Preserve native usage and permission events, carry source timestamps, and accept older hosts' supported control-event formats.
- Restore startup and reconnect subscriptions using the current host's advertised capabilities, and queue workspace directory and label initialization when background tasks are busy.
- Release established timeline subscriptions before requesting replacements to avoid exhausting subscription slots during tab changes.
- Display persisted agent history before native replay, reconcile it in the background, and keep older history available through bounded cursor pages.
- Keep Changes refresh connected under contention by isolating foreground checkout work and waiting for output capacity while allowing small control responses to proceed.
- Support the hosted browser client with shared website login, persistent account sessions, online hosts, browser downloads, and an embedded management tab.
- Treat a moved ShipIt staging bundle as an unknown staged version instead of reporting a failed update diagnostic.
- Group metadata modules by capability, move Workspace lifecycle RPCs into metadata, and keep Agent Skills owned by the provider component.
- Refresh the product guide and keep changed-file UI lint independent of the repository-wide formatting check.

## 0.0.27 - 2026-10-11

- Keep the built-in daemon running after desktop quit when enabled, and reconnect to the same authenticated daemon on the next launch.
- Restore OpenCode ACP tool projections, configuration recovery, native failure reasons, and input order across live turns and history reloads.
- Keep session metadata separate from native routing aliases and reconcile native history before settling completed turns.
- Use browser-based unified sign-in, support phone-only accounts, and preserve relay credentials and online hosts across restarts.
- Import all online-service hosts after sign-in while retaining existing local connections and persistent host records.
- Load the target workspace immediately and synchronize the complete host directory in the background.
- Read timeline pages from a persistent projection index instead of scanning the full conversation history.
- Preapprove Codex computer-use tools in Auto-review while preserving explicit tool policy overrides.
- Decode Markdown file-link paths, improve unsupported-file previews, and keep terminal fonts monospace with the DOM renderer.
- Localize usage controls, remove obsolete help links and pairing RPCs, and reduce periodic daemon work.
- Repair CI quality gates and enforce repository-wide formatting alongside shared client, directory, and workspace regressions.

## 0.0.26 - 2026-10-10

- Prevent terminal crashes when wide characters are clipped by resizing or written into single-row or single-column screens.
- Accept normal startup request bursts with bounded per-group queues while keeping overload rejection and Ping responses available.
- Omit absent OpenCode default thinking options so provider snapshots and host diagnostics pass client validation.

## 0.0.25 - 2026-10-10

- Use the official OpenCode ACP interface for native questions, permissions, cancellation, and restored sessions.
- Show native account usage with pinned windows, used or remaining balances, host selection, and refresh controls.
- Offer Codex Normal, Fast, and Ultrafast speeds from the native model catalog and clear the previous speed when selecting Normal.
- Keep chat reading positions stable, improve search and selection copying, and preserve streamed Markdown block identities.
- Add configurable content width and improve image sizing, file links, Vue highlighting, and Astro parsing.
- Unify Explorer and workspace tabs and improve subagent panes, context details, and overlay interactions.
- Fix desktop window dragging, browser automation targets, and screenshot coordinates after zooming.
- Restore directory, tab, and subagent synchronization after reconnecting and stop retry loops after replica cache writes fail.
- Match OpenCode terminal colors to the desktop appearance and improve terminal editing shortcuts and external links.
- Consolidate summary contracts, isolate directory reads from execution budgets, and remove unused persistence watching.

## 0.0.24 - 2026-10-09

- Add OpenCode native session permissions with Allow, Ask, and Deny controls and distinct icons.
- Improve OpenCode v1/v2 compatibility, saved model recovery, permission denial handling, and session error diagnostics.
- Export bounded, redacted diagnostic evidence with native Harness logs as a shareable attachment.
- Hide uninstalled providers from model selectors while preserving loading and discovery errors.
- Retry failed draft session creation with updated settings and recognize PDFs consistently.
- Keep Codex asynchronous question answers in order after reloading conversation history.
- Explain Antigravity headless permission denials and native failures, and settle affected tools.
- Preserve Chinese IME input in iOS terminals; the native fix requires a separately rebuilt iOS app.
- Consolidate daemon persistence, shared domain values, server protocol, and filesystem capabilities.

## 0.0.23 - 2026-10-08

- Bring the 0.0.23 beta improvements to the stable desktop update channel.
- Reconnect desktop clients after failed local daemon transports and preserve whitespace in streamed Markdown.
- Reflect configured composer models and explain model switches deferred until the current turn finishes.
- Preview PDFs, open external files explicitly, and handle folder drops as directory attachments.
- Transfer large messages in bounded chunks and serialize file uploads with progress and acknowledgements.
- Synchronize the built-in daemon after sign-in and simplify host settings by removing the obsolete Pair device section.
- Fix workspace fork project resolution and allow workspace creation without an initial agent.
- Improve provider auxiliary generation, native session previews, model discovery, and permission compatibility.
- Publish main nightly installers with a commit hash and date, and provide downloadable desktop test packages for pull requests.

## 0.0.23-beta.1 - 2026-10-08

- Publish desktop beta installers and updater metadata on the beta channel, while keeping stable updates on the latest stable release.
- Reconnect desktop clients after a failed local daemon transport closes.
- Preserve Markdown whitespace across streamed message chunks.
- Reflect configured models in the composer and explain model switches deferred until the current turn finishes.
- Synchronize the built-in desktop daemon after sign-in and simplify online host controls.
- Fix workspace fork project resolution and accept workspace creation without an initial agent.
- Improve provider auxiliary generation, native session previews, DeepSeek Harness model discovery, and permission compatibility.
- Align daemon services, file persistence, shared contracts, and RPC ownership across crates.
- Add an independent manual Google Play internal testing pipeline.

## 0.0.22 - 2026-10-07

- Import existing OpenCode and DeepSeek Harness sessions with native permissions, model settings, and resume state; expose OpenCode Build and Plan agents.
- Add Arch Linux local source and AUR binary package recipes.
- Restore live timeline delivery after the canonical method migration by adapting Rust timeline producer notifications at the protocol boundary.
- Reset an existing same-named origin branch to the local workspace reset commit with one force push, while detecting concurrent remote changes.
- Run independent agent sessions concurrently, keep operations ordered within each session, and discover providers in the background without blocking connection readiness.
- Add native Antigravity CLI support with streaming, approvals, cancellation, and restored conversations.
- Restore native DeepSeek Harness interaction, including permission changes, questions, and persistent session history.
- Improve OpenCode v2 discovery and settle completed turns from durable history.
- Preserve large tool results up to 768 KiB and paginate oversized timeline responses without losing complete entries.
- Keep restored conversation history separate from live cache overlays to avoid stale or duplicated timeline entries.
- Align the shared client, protocol, and daemon on canonical Ait method names and session events.

## 0.0.20 - 2026-10-06

- Add unified browser sign-in and registration on desktop and Android when the online service supports Authing, while keeping the existing Ait password sign-in option.
- Add iOS sign-in through the system authentication window, with callback validation, cancellation, and secure session storage.
- Show account expiration independently from session expiration; browser sign-in preserves online host discovery and per-host synchronization.
- Reset workspaces successfully when the original branch name already exists locally, preserving the renamed branch reference and protecting branches used by another worktree.

## 0.0.19 - 2026-10-05

- Reuse a stable daemon identity when host synchronization is restarted or taken over by another client; existing host bindings require the matching online-service update.
- Recover synchronization after a closed or expired registration by using a new registration ID on the next retry.
- Replace the inherited Paseo name in desktop bridge errors with Ait.
- Fix workspace reset failures when a saved path has a trailing separator and the requested path does not.

## 0.0.18 - 2026-10-05

- Keep Codex computer-use screenshots and embedded image metadata from exhausting timeline rows and hiding subsequent replies.
- Separate online-service sign-in from per-host synchronization, with independent host controls and relay leases.
- Add iOS account sign-in, online host discovery, relay connections, secure credential storage, and native downloads.
- Add workspace reset to the latest origin default branch and guide Git actions through commit, push, pull-request, and archive states.
- License Ait under Apache-2.0 and align branded copy and localized date tests.

## 0.0.17 - 2026-10-04

- Show OpenCode tool cards before streamed conclusions and rebuild previously misordered session history on refresh.
- Normalize nullable workspace and project fields to `null` in daemon responses, so directory updates clear stale client state consistently.
- Simplify Agent thinking filters, OpenCode event projection, and terminal service code; remove redundant clones and unreachable branches.

## 0.0.16 - 2026-10-04

- Push workspace and agent directory changes to connected clients, so Hosts and running sessions update promptly.
- Preserve terminal selections when a resize claims the same terminal dimensions.
- Show Codex model discovery and capacity errors while keeping hidden models excluded.
- Show Codex MCP tool names, arguments, results, and native errors without dumping the full event envelope.
- Stabilize agent creation under task-budget contention and isolate background Git fetch failures.
- Move Android APK publishing to a standalone manual workflow; version tags continue to publish desktop builds only.

## 0.0.15 - 2026-10-03

- Add native OpenCode sessions with model discovery, streaming, tool approvals, cancellation, and conversation restore.
- Add account sign-in, account host discovery, and reverse-relay connections on desktop and Android.
- Add optional Android APK publishing for ARM64 and ARMv7; tag releases build only Linux and macOS by default.
- Keep Hosts connected when diffs or directory listings exceed response limits, and improve large-diff loading.
- Show model-specific Codex reasoning options, including max and ultra when supported.
- Harden desktop navigation and connection retries; fix stale workspace notifications, literal Git paths, directory symlinks, and schedule updates.
- Handle empty repository history, oversized setup output, and offline speech capacity errors correctly.

## 0.0.14 - 2026-10-03

- Add theme-aware syntax highlighting to workspace, base, and commit diffs, including multi-line syntax and renamed files.
- Fix diff parsing when source code contains a `diff --git` string, avoiding phantom file entries.
- Align workspace sidebar change counts with the fetched origin base and clear stale counts after merge.
- Accept Codex max and ultra reasoning levels for new and resumed sessions.
- Show the running server version and update release, documentation, feedback, and community links to ait-app/ait.

## 0.0.13 - 2026-10-02

- Fix DeepSeek model discovery when optional descriptions or default reasoning metadata are absent, and accept null descriptions from older servers.
- Add a manual iOS TestFlight workflow for published stable releases, with duplicate-build checks and explicit retries.
- Configure the Ait Android submission profile for Google Play Internal testing and make legacy mobile release workflows manual.

## 0.0.12 - 2026-10-02

- Add DeepSeek Harness as a local ACP provider with model discovery, reasoning options, tool approvals, cancellation, and session restore.
- Refresh remote Git refs for active workspaces in the background and update checkout status after fetching.
- Restore workspace sidebar diff counts, pull/merge request status, CI results, and Git hover details.
- Clear completed and cancelled agent activity reliably while allowing new turns to show their running state.
- Complete localization of settings, provider usage, terminals, browser tools, and workspace navigation.
- Add an Ait iOS EAS release profile and remove the obsolete Paseo documentation link.

## 0.0.11 - 2026-09-30

- Fix live workspace and agent directory updates by translating Rust event names into the client protocol.
- Preserve directory subscription identifiers and synchronization metadata in update events.
- Complete the 0.0.10 release changes, including GitLab support and session/workspace compatibility improvements, after correcting the packaged-app startup failure.

## 0.0.10 - 2026-09-30

- Add GitLab.com and self-hosted GitLab support for merge requests, discussions, pipelines, and worktree checkout through glab.
- Improve project, workspace, and agent directory synchronization, pagination, and activity status.
- Align timeline display, conversation search, session restore, and approval waiting behavior with the client.
- Improve workspace creation with an initial agent, retry handling, pull-request checkout, and archive cleanup.
- Add terminal activity tracking and session events while preserving existing Ait authentication.

## 0.0.9 - 2026-09-28

- Add offline dictation and speech synthesis with automatic background model preparation; the first setup requires an internet connection.
- Fix file panels that keep loading by preserving request IDs across JSON and binary file responses.
- Support wider terminal panels and keep the terminal view mounted while reconnecting.
- Keep application-level terminal errors from disconnecting the Host, and improve desktop lifecycle diagnostics.

## 0.0.8 - 2026-09-28

- Search the whole conversation with match counts, Markdown-aware matching, and next/previous navigation across messages.
- Keep Codex sessions running after large generated images, and restore large image output from native history.
- Use Ait workspace metadata and `ait.json` project settings while retaining read compatibility with existing project files.
- Remove retired relay pairing, plugin interfaces, and legacy Node CLI installation entries.
- Align desktop and mobile connections with the authenticated Ait server and local Ait client packages.

## 0.0.7 - 2026-09-27

- Isolate Ait profiles, browser sessions, links, updater caches and launch variables from Paseo.
- Protect Paseo skills and Git stashes with independent Ait ownership and naming.
- Connect Remote SSH to the authenticated Rust server and separate mobile application IDs.
- Add persistent desktop server listen settings and update the copyright name to Necokeine.
- Switch Linux and macOS desktop releases to the new Ait app in apps/desktop.
- Bundle only the independent Rust server; remove legacy daemon, worker and CLI sidecars.
- Include automatic update metadata and verify packaged server startup and lifecycle.
- Repair settings navigation and the bundled release-notes page; remove unsupported plugin settings.
- Add Chinese translations for Layout, Add Project and scheduled tasks, now named 定时任务.
- Replace the home Sponsor link with Email.

## 0.0.6 - 2026-09-27

- Apply the orange swift logo across desktop, mobile and Web.
- Use Ait in application names and interface translations.
- Align desktop, mobile, Web and local workspace package versions with the Ait release.
