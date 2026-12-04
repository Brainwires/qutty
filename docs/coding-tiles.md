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
  text files as embedded resources); `session/cancel` for Stop and Escape.
- `session/update` notifications become the transcript:

  | Update                                 | In the tile                                                           |
  | -------------------------------------- | --------------------------------------------------------------------- |
  | `agent_message_chunk`                  | The reply, as markdown                                                |
  | `agent_thought_chunk`                  | A Thinking row                                                        |
  | `user_message_chunk`                   | Nothing (your message is in the transcript already)                   |
  | `tool_call`, `tool_call_update`        | A tool row: `Read`, `Edit` / `Write` with its diff, `Bash`, `Grep`, … |
  | `plan`                                 | One "Plan (1/3): ✓ … · ▸ … · ○ …" line, replaced as the plan moves on |
  | `available_commands_update`            | Kept (Debug info lists them; the prompt box's `/` menu comes later)   |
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
clients without a browser), and **Retry** sends your last message again.

### Limits

A turn that fails for quota or a rate limit shows the banner over the transcript
with the agent's own words. There is no quota banner when the tile starts yet:
`agy usage --json` prints the account's quota, but its fields have not been
checked against a real account, so Qutty does not read it.

### Resume

The tile keeps its ACP session id (Antigravity's conversation id) and resumes it
when the tile comes back, after Retry, and after a Sandbox change. ⋯ → Open in
terminal runs `agy --conversation <id>` in a terminal tile. Picking an older
session is not there yet.

### Checked against

`agy` 1.5.24: `agy --help`, `agy acp --help`, and the changelog bundled in the
binary. No Antigravity session was run while writing the adapter; the unit and
end-to-end tests run the real ACP client against a scripted agent
(`lib/agent/acp-demo.ts`). A newer `agy` gets a note in the tile, and anything
the client does not recognise is listed under ⋯ → Debug info.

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
