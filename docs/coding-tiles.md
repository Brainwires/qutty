# Coding tiles

A Coding tile (+ ▾ → Coding) is Qutty's own chat view on a coding agent that
runs headless: no terminal UI, the agent's process speaks a machine protocol and
Qutty draws the conversation. Every backend goes through one boundary
(`lib/agent/adapter.ts`: an adapter reports events, the tile draws them), so the
transcript, the permission cards, the Changes tab, the login card and the limits
banner are the same for all of them.

| Coding ▸      | Runs               | Protocol                             | Code                                                      |
| ------------- | ------------------ | ------------------------------------ | --------------------------------------------------------- |
| Claude Code   | `claude -p`        | stream-json                          | `lib/agent/claude-stream.ts`, `desktop/agent-claude.ts`   |
| Codex         | `codex app-server` | Codex's JSON-RPC                     | `lib/agent/codex-app-server.ts`, `desktop/agent-codex.ts` |
| Antigravity   | `agy acp`          | Agent Client Protocol (ACP)          | `lib/agent/acp.ts`, `desktop/agent-acp.ts`                |
| Ollama        | Qutty's own loop   | Ollama's API                         | `lib/agent/inference-agent.ts`                            |
| Anthropic API | Qutty's own loop   | Anthropic's API, with your saved key | `lib/agent/inference-agent.ts`                            |

## Antigravity (ACP)

Coding ▸ Antigravity drives Google's Antigravity CLI (`agy`) through a generic
[Agent Client Protocol](https://agentclientprotocol.com) client. Antigravity is
the first ACP agent; the client knows nothing about it, so another ACP agent is
a profile (its executable and arguments, `desktop/agent-acp.ts` `AcpProfile`)
and an agent kind.

The row shows when `agy` is installed (on `PATH` or in a user bin folder such as
`~/.local/bin`). + ▾ → Terminal ▸ Antigravity runs `agy`'s own terminal UI
instead.

### The protocol

Qutty speaks ACP protocol version **1**, the only stable one, as in the
`agent-client-protocol-schema` crate 1.22.0
([agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol)
at `0c13ace`, `agent-client-protocol-schema/src/v1/`) and the protocol pages on
agentclientprotocol.com. An agent that answers `initialize` with another version
is refused with a message saying so.

JSON-RPC 2.0 on the agent's stdin and stdout, one message per line:

- `initialize`, then `session/new` (the folder, and Qutty's hub as an MCP
  server), or `session/resume` for the tile's own session (`session/load` when
  the agent has no `session/resume`; the history it replays is not shown again,
  the tile keeps its own transcript).
- `session/prompt` with your message as content blocks (text, images, attached
  text files as embedded resources, a `resource_link` for each `@path` the text
  mentions); `session/cancel` for Stop and Escape.
- `session/update` notifications become the transcript:

  | Update                                 | In the tile                                                           |
  | -------------------------------------- | --------------------------------------------------------------------- |
  | `agent_message_chunk`                  | The reply, as markdown                                                |
  | `agent_thought_chunk`                  | A Thinking row                                                        |
  | `user_message_chunk`                   | Nothing (your message is in the transcript already)                   |
  | `tool_call`, `tool_call_update`        | A tool row: `Read`, `Edit` / `Write` with its diff, `Bash`, `Grep`, … |
  | `plan`                                 | One "Plan (1/3): ✓ … · ▸ … · ○ …" line, replaced as the plan moves on |
  | `available_commands_update`            | The prompt box's `/` menu (and Debug info)                            |
  | `current_mode_update`                  | The header's mode                                                     |
  | `config_option_update`                 | The header's models and efforts                                       |
  | `usage_update`                         | The context meter; the cost in a turn's footer                        |
  | `notice`, `compaction_update`          | A line in the transcript                                              |
  | `session_info_update` and a few others | Skipped                                                               |
  | anything else                          | Counted under Debug info → Unrecognised events                        |

- The agent's requests: `session/request_permission` (below),
  `fs/read_text_file` and `fs/write_text_file` (answered from disk; `agy` 1.5.24
  does not use them). Qutty does not offer terminals or forms (`terminal/*`,
  `elicitation/create`): those, and any request it does not know, are answered
  "method not found" and counted as unrecognised.

### Permission

The agent asks before a tool call with a list of options (`allow_once`,
`allow_always`, `reject_once`, `reject_always`). The card in the tile has
Qutty's three buttons:

- **Allow** answers `allow_once`.
- **Deny** answers `reject_once`.
- **Allow always** answers `allow_once` too, and Qutty remembers a scoped rule
  for the rest of the session, as for Claude Code: the command (`npm test` and
  its arguments), the file, or the folder of edits. The agent goes on asking,
  and the rule answers for you. The agent's own `allow_always` is not used
  (unless it offers no `allow_once`): what it would remember is the agent's to
  decide, and one click must not allow more than the button says. A command the
  agent describes without naming it gets no "Allow always".
- Stop while a question is open answers it `cancelled`, as the protocol asks.

An edit's card shows its diff. Once the edit is done its row has the same diff,
and the Changes tab lists the file with Accept, Revert and Open in editor.

### Mode, model, effort, Sandbox

- **Mode** (the header's pill): the modes the session lists, switched with
  `session/set_mode` while the agent runs (no restart, the turn under way goes
  on). Antigravity's are `default` (asks), `accept-edits`, `plan` and `auto`.
  Until the first message starts the session, the pill offers those four. When
  the agent changes its own mode, the pill follows.
- **Model**: the session's own list, switched with `session/set_config_option`
  (or `session/set_model` on an agent with the older `models` state). "default"
  leaves the session's model as it is.
- **Effort**: the thinking levels the session lists for its model, switched the
  same way; `low` … `max` until it has listed them.
- **Sandbox** (the tile's ⋯ menu): `agy acp --sandbox`. Changing it starts the
  agent over, resumed in the same session.

`agy acp` takes no `--model`, `--effort` or `--mode` flags (`agy acp --help`),
which is why all three are set over the protocol.

### Login

Qutty never sees or stores credentials and never calls ACP's `authenticate`.
When the agent answers "authentication required" (error -32000, at the start or
for a prompt), the tile shows the "Not logged in to Antigravity" card: **Log
in** runs `agy acp --login` in a terminal tile ("Log in with Google
interactively, then exit", the login `agy`'s ACP server itself offers for
clients without a browser), and **Retry** sends your last message again. That
login is out-of-band: Qutty opens its Google link in the system browser for you,
and you paste the code Google shows back into the login tile (see
[Logging in](#logging-in)).

### Limits

A turn that fails for quota or a rate limit shows the banner over the transcript
with the agent's own words. There is no quota banner when the tile starts yet:
`agy usage --json` prints the account's quota, but its fields have not been
checked against a real account, so Qutty does not read it.

### Resume

The tile keeps its ACP session id (Antigravity's conversation id) and resumes it
when the tile comes back, after Retry, and after a Sandbox change. ⋯ → Open in
terminal runs `agy --conversation <id>` in a terminal tile. An older session is
picked in the launch dialog (Resume a past session, below), when the agent lists
its sessions (`session/list`).

### Checked against

`agy` 1.5.24: `agy --help`, `agy acp --help`, and the changelog bundled in the
binary. No Antigravity session was run while writing the adapter; the unit and
end-to-end tests run the real ACP client against a scripted agent
(`lib/agent/acp-demo.ts`). A newer `agy` gets a note in the tile, and anything
the client does not recognise is listed under ⋯ → Debug info.

## Logging in

When a Coding tile's agent is not logged in, the tile shows the login card.
**Log in** runs the CLI's own login in a terminal tile (`claude auth login`,
`codex login`, `agy acp --login`); Qutty never sees or stores the credentials.

**No code to copy.** Claude Code and Codex log in through a localhost callback:
the CLI listens on a local port, and the sign-in page redirects to
`http://localhost:<port>/callback` when you are done. Qutty opens that page in a
**web tile beside the login tile**, so the callback lands in Qutty and the login
finishes by itself:

| CLI         | How Qutty gets the sign-in page                                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `BROWSER=~/.qutty/bin/qutty-browser` in the login tile (macOS, Linux). Claude Code hands it the page; `qutty-hook open <url>` passes it to the window.                                                         |
| Codex       | The same on Linux (a web tile). On macOS and Windows Codex ignores `$BROWSER` and opens the system browser itself; Qutty leaves it there (no second tab), and its localhost callback still finishes the login. |
| Antigravity | No localhost callback: its Google link opens in the system browser, and Google's code is pasted back into the login tile.                                                                                      |

Why it used to ask for a code: Claude Code always prints its _manual_ link ("If
the browser didn't open, visit: …"), whose redirect is a page that shows a code
to paste at "Paste code here if prompted >". The link it opens in the browser is
the localhost one. Clicking the printed link was the copy-and-paste login. Qutty
now never opens a link that does not come back to this machine.

**Sign in with Google, Apple or Microsoft: continue in your browser.** Signing
in with Google inside a web tile currently fails, and Apple and Microsoft may
refuse embedded browsers too. While the login's web tile shows one of their
sign-in pages (you clicked "Continue with Google"; a popup to one of them loads
in the login tile itself), its bar is highlighted and offers **Continue in your
browser**. It opens the login's own sign-in page in your default browser, closes
the web tile, and the card says "Google sign-in continues in your browser". Sign
in there; the CLI's localhost callback still finishes the login, with no code to
paste, and the card goes. Qutty never switches by itself, and only a login's web
tile shows the offer: an ordinary web tile shows Google like any other site.
Passkeys in web tiles are tracked separately (they need Apple's browser passkey
entitlement and Denext support).

The sign-in pages that get the offer (`HANDOFF_HOSTS` in `lib/agent/login.ts`):

| Provider  | Hosts                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| Google    | `accounts.google.com`, `accounts.youtube.com`; `/o/oauth2/…` and `/signin/oauth…` on any `google.com` host |
| Apple     | `appleid.apple.com`                                                                                        |
| Microsoft | `login.microsoftonline.com`, `login.live.com`                                                              |

A host matches exactly or, for `google.com`, as a subdomain; look-alikes such as
`accounts.google.com.evil.example` never do (http(s) only).

You can also pick the browser yourself: **Log in with system browser** on the
card, or **Open in system browser instead** on the card or the web tile's bar
while a login runs. Antigravity (Google only) always uses the system browser,
and so does Codex on macOS and Windows (the card offers no system-browser button
there).

**The card goes at once.** When the login tile exits with success, its web tile
closes and Qutty asks the CLI whether you are logged in (`claude auth status`,
`codex login status`; Antigravity has no status command, so its login's
successful exit counts). Logged in: the card goes, and your next message runs on
the new login, with no message sent for you. Still logged out: the card stays.
Qutty also asks again when the tile is focused or the app becomes active (at
most every 5 seconds, no polling). **Retry** stays on the card.

The web tile's sign-in page is ordinary browser state: Qutty keeps nothing of
its own about the login, and web tiles have no private session mode yet.
`codex login --device-auth` (a code entered on another device) is not used; run
it in a terminal yourself if you need it. A `browser` key in Claude Code's own
settings wins over `$BROWSER`.

## The prompt box and the transcript

### `/` commands

Typing `/` at the start of the prompt opens a menu of slash commands over the
box. Typing on filters it (a name's start first, then a word's start, so `rev`
finds `code-review`, then the letters in order); ↑ / ↓ move, Enter or Tab
inserts the command and a space, Escape closes it (it opens again once the word
is deleted or a new `/` is typed). Enter on a command typed out whole sends it.
These keys are the prompt box's own and act only while the menu is open; no
shortcut is added to the app.

| Source      | What the menu lists                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Qutty       | `/clear`, `/model`, `/compact` (always, first)                                                                                                                                                                                                                                                                                                                                                                                     |
| Claude Code | `system/init`'s `slash_commands` (built-in commands, skills, `.claude/commands/` files), its `skills` (marked Skill) and its `agents` (subagents, inserted as `@agent-<name>`, the mention that runs that subagent); `system/commands_changed` replaces the list with descriptions ([Agent SDK slash commands](https://code.claude.com/docs/en/agent-sdk/slash-commands), [Subagents](https://code.claude.com/docs/en/sub-agents)) |
| Codex       | Qutty's three only: the app-server protocol lists no slash commands (they are its terminal UI's own; `skills/list` lists skills, which Codex invokes as `$skill`, not `/`)                                                                                                                                                                                                                                                         |
| ACP         | `available_commands_update` (`name`, `description`, `input.hint`)                                                                                                                                                                                                                                                                                                                                                                  |

Qutty handles three itself:

- **`/clear`** starts a new session in the tile (as ⋯ → New session). With more
  than 20 rows in the transcript it asks first, over the prompt box.
- **`/model`** opens the header's model picker. Nothing is sent.
- **`/compact`** goes to the agent: Claude Code compacts (`compact_boundary`),
  Codex gets `thread/compact/start` (its compaction, a turn of its own), an ACP
  agent gets the text.

Any other `/word` goes to the agent as text (Claude Code runs commands and
skills given that way; an unknown one reaches the model).

### `@` files

Typing `@` at a word's start opens a picker of the tile's folder's files, ranked
by what follows (the file name first, then the path, then the letters in order);
the same keys as the `/` menu. A pick inserts `@path` (`@"path with space"`).

- The list comes from the backend:
  `git ls-files --cached --others
  --exclude-standard -z` in the folder
  (tracked files, and untracked ones that are not ignored), else a breadth-first
  walk of it (no hidden, `node_modules`, `target`, `dist`, `build` folders; at
  most 50,000 files, 12 levels). The hub keeps a folder's list for 2 s; the page
  keeps it per folder and asks again when the prompt box takes the keyboard and
  its list is more than 5 s old. No timers.
- What each backend gets: Claude Code reads `@path` in the prompt itself.
  Codex's own composer turns a picked `@path` into the plain path (quoted when
  it has a space), so Qutty sends that. An ACP agent gets the text as typed plus
  a `resource_link` block (`file://` URI) per mentioned file, which every ACP
  agent must take in a prompt.

### Resume a past session

The launch dialog (+ ▾ → Coding ▸ …) has **Resume a past session**: opened, it
lists the folder's recent sessions with their title (or first prompt), when they
were last used and, where known, how many messages. Picking one makes Open read
Resume; the tile opens on that session with its history shown. The list is asked
for only when the section is opened (and again when the folder changes).

| Backend     | Listing                                                                                                                                                                                                                                                                                                                                                                            | History                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Claude Code | The transcript files `<config>/projects/<slug>/*.jsonl` (`~/.claude` or `$CLAUDE_CONFIG_DIR`; the slug is the folder with every non-alphanumeric character `-`), newest by modification time first; only the 30 newest are opened, each read up to 8 MB. Title: `custom-title`, else `ai-title`, else `summary`, else the first prompt typed. Messages: prompts typed and replies. | Read from the same file (`lib/agent/claude-history.ts`)                                                |
| Codex       | `thread/list` (`cwd`, newest first) of a short-lived `codex app-server`: `name`, else `preview`, `updatedAt`. No message count.                                                                                                                                                                                                                                                    | `thread/resume` with `excludeTurns: false`: each turn's items drawn as the live notifications would be |
| ACP         | `session/list` (`cwd`) of a short-lived agent process, when its `sessionCapabilities.list` says it has it; else the dialog says the agent does not list its sessions.                                                                                                                                                                                                              | `session/load` (preferred over `session/resume` for this), its replayed updates kept as the history    |

The history goes above the transcript once (its rows' ids are prefixed `h:`),
and only for a tile with no saved transcript of its own. These folders and
agents are only ever read.

### New worktree

**Create a new worktree** in the launch dialog (desktop app) makes a branch
`qutty/<agent>-<date>-<time>` and checks it out where Source Control puts
worktrees (Settings → Source Control → Worktree folder, else
`<repo-parent>/.qutty-worktrees/<repo>/<branch>`), with Source Control's own
`worktreeAdd` (`git worktree add -b`); the tile runs there. A folder outside a
repository, or a git failure, is said in the dialog. Not with a past session.

### Copy, export, find

- **Copy**: each prompt and reply has a Copy button in its corner while the
  pointer is over it (the text as it is: a reply's markdown).
- ⋯ → **Copy conversation as Markdown**, and **Export conversation…**, which
  saves the same Markdown to a `.md` file through the OS save panel (Denext's
  `dialogs` capability, `saveFile`: the runtime writes the file). Prompts are
  headed "You", replies by the backend's name; a tool call is one line
  (`Tool(arg)` and how it went), a question its answer; thinking and turn
  footers are left out.
- **Find**: ⌘F (Ctrl+F off macOS) while the tile has the keyboard, or ⋯ → Find….
  These are the web tiles' Find keys: the workspace routes them to a focused web
  tile only, so in a Coding tile they reach the tile's own handler and nothing
  else (the terminal never sees them). In the bar, Enter / Shift+Enter (or ⌘G /
  ⇧⌘G) step, Escape closes. Every occurrence among the rows drawn is painted
  (the CSS Custom Highlight API; the current match's row is outlined), the count
  says which match of how many, and a match inside a collapsed row opens it: a
  group of reads, a subagent, a tool's detail, a thinking block, a long output's
  hidden lines.

### Long transcripts

A transcript of more than 150 items draws only those within 1,200 px of the view
and keeps the space of the rest (each item's measured height, else an estimate;
`lib/agent/window.ts`), so 3000 rows scroll as smoothly as 30. Find's current
match is always drawn. The rows are indexed by id (per rows array, handed on to
the copy a delta makes), so a streamed delta finds its row without scanning.

### MCP servers, hooks, the same file twice

- ⋯ lists the agent's **MCP servers** and their status: Claude Code's
  `system/init` `mcp_servers` (`connected`, `failed`, `needs-auth`, `pending`,
  `disabled`), Codex's `mcpServerStatus/list` (`runtimeStatus`) and its
  `mcpServer/startupStatus/updated`. ACP has no MCP status.
- **Claude Code's own messages** become notices: a hook's output, its
  `systemMessage`, or its failure (`system/hook_response`), hook feedback and
  slash-command output (`informational`, `local_command_output`) and
  `notification`s. Claude Code sends hook events only for SessionStart and Setup
  hooks unless started with `--include-hook-events`, which Qutty does not pass
  (an older Claude Code would refuse the flag).
- When two Coding tiles in the same folder edit the same file within a turn (one
  edits it during the other's turn, or while the other's turn that edited it
  still runs), both get a warning notice naming the other tile and the file,
  once per turn.

## Interactive tools

When the agent asks something, proposes a plan, keeps a to-do list or hands work
to a subagent, the tile draws it as a card instead of raw tool input. The parts
are in `lib/agent/interactive.ts` (pure) and `app/agent-interactive.tsx` (the
cards); each backend maps its protocol onto them.

### Question card

The agent's questions, one card per request: each question with its header, its
options as buttons (radio-style, or checkboxes where it allows several) with
their descriptions, and an **Other** field for an answer of your own. **Answer**
sends them; **Dismiss** answers nothing.

- **Claude Code** — the `AskUserQuestion` tool asks for permission like any
  tool. Its input is
  `{questions: [{question, header, options: [{label,
  description}], multiSelect}]}`;
  the answer is an allow whose `updatedInput` carries `answers`, keyed by each
  question's text, each value the label picked (several joined with `,`) or the
  text typed for Other
  ([Handle approvals and user input](https://code.claude.com/docs/en/agent-sdk/user-input)).
  Dismiss is a deny that tells Claude the question was dismissed. The same
  answer goes over the hub's `--permission-prompt-tool` and the stdio
  `can_use_tool` reply.
- **Codex** — `item/tool/requestUserInput`
  (`questions: [{id, header, question,
  isOther, isSecret, options}]`),
  answered `{answers: {<id>: {answers:
  [...]}}}`; Dismiss answers no answers.
  An MCP server's `mcpServer/elicitation/request` in `form` mode is a card made
  from its `requestedSchema` (an enum or `oneOf` is a choice, a boolean Yes /
  No, an array of enums a multiple choice, anything else free text), answered
  `{action: "accept", content}`; Dismiss declines. `url` elicitations are
  declined. Both from `codex-rs/app-server-protocol` at `rust-v0.167.0`
  (`common.rs`, `v2/item.rs`, `v2/mcp.rs`); `requestUserInput` is marked
  experimental there and Codex raises it in Plan collaboration mode.
- **ACP** — Qutty declares `clientCapabilities.elicitation.form` and answers
  `elicitation/create` (`{mode: "form", message, requestedSchema}`) with
  `{action, content}`, from the same card (stable in v1 since the
  `agent-client-protocol-schema` crate's 1.22.0, `src/v1/elicitation.rs`). `url`
  mode is not declared.

### Plan card

- **Claude Code** — `ExitPlanMode` shows its `plan` as markdown with
  **Approve**, **Approve + accept edits** and **Keep planning** (with a note for
  Claude). Approve allows the tool; Approve + accept edits also sends the
  permission update
  `{type: "setMode", mode: "acceptEdits", destination:
  "session"}` (the Agent
  SDK's `PermissionResult.updatedPermissions`,
  [TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript));
  Keep planning denies it with the note. The header's mode follows: on approval
  it shows the mode picked (Approve: `default`), and Claude Code's own
  `permissionMode` in `system/init` and `system/status` keeps it right after
  that. No restart.
- **Codex** — the `plan` item (Plan mode's written plan) is a plan card to read;
  Codex asks no approval for it.
- **ACP** — a markdown plan (`plan_update` with `{type: "markdown"}`) is a plan
  card to read. Qutty does not declare `clientCapabilities.plan`, so agents send
  the `plan` update below instead.

### To-do checklist

A panel at the top of the transcript that stays put while it scrolls (click its
head to collapse it): each step pending (○), in progress (▸, with its "doing"
text) or done (✓), and how many are done.

- **Claude Code** — `TodoWrite` (the whole list each time:
  `todos: [{content,
  status, activeForm}]`), and the newer Task tools:
  `TaskCreate` (`subject`, `activeForm`; its id from the result's
  `tool_use_result.task.id`, else "Task #N" in the text) and `TaskUpdate`
  (`taskId`, `status`, `deleted` removes it)
  ([Todo tracking](https://code.claude.com/docs/en/agent-sdk/todo-tracking)).
  Each `TodoWrite` row is a one-line summary ("1/3 done · Running the tests")
  that expands to the list as it was then. A subagent's to-dos stay its own.
- **Codex** — `turn/plan/updated`
  (`plan: [{step, status: "pending" |
  "inProgress" | "completed"}]`).
- **ACP** — the `plan` update (`entries: [{content, priority, status}]`).

Codex and ACP plans also leave one "Plan (1/3): ✓ … · ▸ … · ○ …" line in the
transcript that follows them.

### Subagents

A subagent's work is nested under the tool call that started it, collapsed to
its progress ("3 tools…" while it runs, the count once done, the subagent's
answer at the end) and expanded on a click, or by itself while something in it
waits for you. Each subagent keeps its last 200 rows (its call's row says how
many earlier ones went); they count toward the transcript's 3000.

- **Claude Code** — lines with `parent_tool_use_id` belong to the subagent of
  that Task / Agent call. Claude Code forwards their tool calls by default and
  their text and thinking with `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT`, which the
  tile sets
  ([Follow subagent messages](https://code.claude.com/docs/en/headless#follow-subagent-messages);
  an environment variable rather than `--forward-subagent-text`, so an older
  Claude Code ignores it instead of refusing to start).
- **Codex** — a `collabAgentToolCall` item names the sub-agent threads it talks
  to (`receiverThreadIds`); those threads' items are nested under it.
- **ACP** — Qutty declares `clientCapabilities.subagents`; a `subagent_update`
  announces a child session (its title is the row), the child's own
  `session/update`s are nested under it, and it is done once its `state` is
  `idle`.

### Queue

Messages typed while a turn runs wait over the prompt box. Each can be edited
(**Edit**, Enter saves) or removed (**×**) before it goes. **Send now** stops
the turn under way and sends the queue; **Clear** drops it. Escape (Stop) keeps
the queue, paused, until Send now or Clear.

### Command output

Codex's `item/commandExecution/outputDelta` streams into the command's row as it
comes (its last line in the row's summary while it runs). Claude Code reports a
command's output only with its result.

### Changes tab: Codex

Codex reports its file changes as unified diffs, not edits. Revert applies each
diff in reverse, newest first: a hunk's new lines (found at its line, or the
nearest place they still are) go back to its old ones, and a file the change
created is removed. If a hunk's lines are gone (the file changed since), nothing
is written and the reason is shown.

### Parity gaps

|                          | Claude Code                                             | Codex                                       | ACP                                    |
| ------------------------ | ------------------------------------------------------- | ------------------------------------------- | -------------------------------------- |
| Questions                | AskUserQuestion                                         | requestUserInput, MCP form elicitation      | form elicitation                       |
| Plan approval            | ExitPlanMode (Approve / + accept edits / Keep planning) | none in the protocol: the plan is read only | none: a markdown plan is read only     |
| Checklist                | TodoWrite, Task tools                                   | `turn/plan/updated`                         | `plan`                                 |
| Subagents                | Task / Agent                                            | `collabAgentToolCall` threads               | `subagent_update` sessions             |
| Streaming command output | no (whole result)                                       | yes                                         | no (`terminal` content is not offered) |
| Revert                   | exact (edits, `originalFile`)                           | the diff in reverse                         | exact (old and new text)               |

- URL elicitations (Codex, ACP) are declined: Qutty opens no elicitation pages.
- `AskUserQuestion` is not available inside Claude Code's subagents (Claude
  Code's own limit), so subagent questions are always permission questions.
- An `ExitPlanMode` whose input carries no `plan` text (a Claude Code that keeps
  the plan only in its plan file) shows the card without the plan.
- Which mode Claude Code goes on in after a plain Approve is not documented; the
  header shows `default` until Claude Code's next `permissionMode` says
  otherwise.

## Moving a Coding tile to another window

A Coding tile moves between windows the way a terminal does: its header's
right-click menu ("Move to Workspace N", "Move to New Window"), dragging its
header out of the window (dropped on another window, or torn off into a new
one), or Window → Move Tile to …. A window's only tile does not tear off (it
would just be the window again).

The agent keeps running. Its session lives in the app's hub, not in the window
(`lib/agent/sessions.ts`), so a move only hands it over to the target window's
workspace (`AgentSessions.handOver`, in the same step as the two workspace
snapshots: `desktop/tile-move.ts`). Nothing restarts: a turn under way goes on,
an open permission, question or plan card stays open and can be answered in the
new window, the to-do checklist and the queue stay, and the header's model, mode
and effort pickers come along in the tile. The arriving tile attaches to the
session as a reloaded window does and draws its transcript from it; the
session's events are numbered and sent to every window, so the ones emitted
while the tile moved are neither lost nor shown twice.

What follows the tile: `list_peers` and messages (its hub id, `agent-N`, does
not change), the companion's attention and the badge, a notification's click (it
opens the window that shows the tile now) and its questions. Ending the window
it left (or closing it right after, as when it was that window's last tile) no
longer ends the session; ending the window it is in now does. A window that
holds only Coding tiles is kept, detached, when it closes, like one with
terminals: reopened from the Workspaces menu, its tiles attach to their sessions
again.

Per-window state that is not the session's starts fresh in the new window: the
Changes tab's "reviewed" marks and an unsent draft in the prompt box.

## Windows

Coding tiles run on a Windows source build (docs/windows.md). What differs:

- **How the CLI starts.** macOS and Linux run each CLI in a hidden PTY behind a
  bash wrapper. Windows has no bash and ConPTY rewrites what passes through it,
  so the CLI runs as a plain child process with piped stdio
  (`desktop/agent-process.ts`, `lib/agent/spawn.ts`): stdout carries the JSON
  lines, stderr the diagnostics, and the tile's hub variables (`QUTTY_HUB`,
  `QUTTY_TILE_TOKEN`) go in its environment. The CLI is found through `PATHEXT`
  on `PATH` and the per-user install folders (`%USERPROFILE%\.local\bin`,
  `%APPDATA%\npm`, …). An `.exe` (`claude.exe`, `codex.exe`, `agy.exe`) starts
  directly. A batch file (npm's `claude.cmd`, `codex.cmd`) starts as `cmd.exe`
  with a command line Qutty builds itself (every argument quoted, `%` defused,
  safe against BatBadBut) and passes raw. Stopping a tile closes the CLI's stdin
  and ends its process tree (`taskkill /T`).
- **Multi-line system prompt.** cmd.exe cannot carry a line break in an
  argument. With npm's `claude.cmd`, a preset's multi-line system prompt goes in
  a temporary file (`--append-system-prompt-file`, in Claude Code 2.1.304 and
  later) that is removed when the session ends. `claude.exe` takes it inline.
- **Ollama and Anthropic API tiles.** Their Bash tool runs in Git Bash
  (`bash.exe -lc`) when Git for Windows is installed, else in PowerShell
  (`pwsh`, then Windows PowerShell). The model is still told the tool is bash.
- **Paths.** Folders may be `C:\…`, `C:/…` or `\\server\share\…`; `~\x` works
  like `~/x`. Paths in the Changes tab, the permission rules and the in-process
  tools take either separator and ignore ASCII case (`lib/agent/paths.ts`). A
  path Windows would read differently from its text never gets or matches an
  "Allow always" rule: a `\\?\` path with `..` or `/`, a `\\.\` device path, an
  alternate data stream (`a.txt::$DATA`), a name ending in `.` or a space.
- **Bash rules.** Claude Code's Bash tool runs Git Bash on Windows, but another
  agent's command may reach cmd.exe or PowerShell, so on Windows a command with
  `^`, `%VAR%` or `(…)` is never scoped by "Allow always". On macOS and Linux
  those characters are plain (`git log HEAD^` can be remembered); the POSIX ones
  (`;`, `&`, `|`, backticks, `$(`, `${`, `<`, `>`, a newline) are refused on
  every OS.
- **Past sessions.** Claude Code keeps them under
  `%USERPROFILE%\.claude\projects\<slug>` (or `%CLAUDE_CONFIG_DIR%`). The slug
  is Claude Code's own rule on every OS: each character but an ASCII letter or
  digit becomes `-` (`C:\src\app` → `C--src-app`), and a slug over 200
  characters is cut and given a hash.
- **`@` files.** `git ls-files` (or the bounded walk) lists the folder's files
  with `/`, and a mention is inserted that way, relative to the folder.
- **Resume after a restart.** The resume line is typed for the tile's shell:
  `Set-Location -LiteralPath '…'; if ($?) { & claude … }` in PowerShell,
  `cd /d … && claude …` in cmd.exe. A word with `%` cannot be typed safely into
  cmd.exe, so that agent is not resumed there.
- **Permission prompts.** "Flash the taskbar button" instead of "Bounce the Dock
  icon" (Linux: "Mark the window as urgent").

Limits on Windows:

- Windows PowerShell 5.1 passes an argument with `"` in it to a program mangled.
  Codex's hub overrides (`-c mcp_servers.qutty.command="…"`) have them, so a
  Codex resumed in a Windows PowerShell 5.1 tile may lose the hub wiring;
  PowerShell 7 is fine.
- Without Git Bash, the Ollama and Anthropic API tiles' Bash tool runs
  PowerShell while the model writes bash.
- The unit tests drive a fake `claude.cmd` and this Deno as an `.exe` through
  the real piped spawn on the Windows CI leg
  (`tests/agent_windows_spawn_test.ts`); no real Claude Code, Codex or
  Antigravity session has been run on Windows.
