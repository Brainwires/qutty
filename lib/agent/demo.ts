/**
 * The demo backend's agent (plain-browser development and the e2e suite): a scripted Claude Code
 * session. Each turn is replayed as Claude Code's own stream-json lines (the shapes of the
 * recorded fixtures in tests/fixtures/agent/) through the real parser
 * (lib/agent/claude-stream.ts), so the demo drives the tile exactly as the real thing would:
 *
 * - any prompt: thinking, a line of text, a `Read` of `notes.md`, a `Grep`, an `Edit` of
 *   `notes.md` that asks for permission (Allow applies the change, Deny refuses it; the greeting
 *   flips between hello and goodbye each time), a `Bash`
 *   command, and a markdown answer (a heading, a list, a code block, a link), then a footer;
 * - a prompt with `plan`: only the looking (thinking, text, the read and the grep), no edit;
 * - a prompt with `slow`: the same, a step every 400 ms (time to interrupt it);
 * - a prompt with `fail`: the turn fails with an API error;
 * - a prompt with `hello`: a one-line answer, no tools;
 * - a prompt `link <url>`: a one-line answer linking to `<url>`, no tools;
 * - a prompt with `write`: after the edit, a `Write` that creates `summary.md` (asking too);
 * - a prompt with `login`: the first time (per {@linkcode DemoAccount}), Claude Code's "Not logged
 *   in" (an assistant `error: authentication_failed` and a failed result): the login card; again
 *   (Retry), a one-line answer;
 * - a prompt with `limits`: a `rate_limit_event` (90% of the weekly limit), an `api_retry` (a
 *   429), a `compact_boundary`, an event type the parser does not know, then a one-line answer;
 * - a prompt with `question`: an AskUserQuestion (a single choice with Other, and a multiple
 *   choice), asked through `hooks.ask`, then an answer saying what was picked;
 * - a prompt with `propose`: an ExitPlanMode with a plan; approved, a `system/status` with the
 *   permission mode it goes on in (the header follows) and a line; kept, a line;
 * - a prompt with `todo`: TodoWrite three times as its steps move on (the checklist), then an
 *   answer;
 * - a prompt with `subagent`: a Task whose subagent thinks, reads `notes.md` and answers, its lines
 *   carrying `parent_tool_use_id` (nested under the Task), then the Task's result and an answer.
 *
 * - a prompt `/compact`: a `compact_boundary` and the turn's end.
 *
 * Every API message reports its `usage` and each result its `modelUsage` (a 200k window), so the
 * header's context meter shows. Each `system/init` lists slash commands, a skill, a subagent and
 * two MCP servers (the prompt box's `/` menu, the header menu's MCP servers), and the demo's
 * "transcript files" start with one past session (the launch dialog's Resume a past session).
 *
 * The session's permission mode counts as Claude Code's would: `plan` only looks, `acceptEdits`
 * and `bypassPermissions` edit without asking.
 *
 * The edits are real on a small in-memory file system ({@linkcode DemoFiles}, shared by a demo
 * backend's sessions: the Changes tab reverts them), and each session writes its history the way
 * Claude Code writes its transcript file ({@linkcode DemoHistory}: a resumed session reads it,
 * lib/agent/claude-history.ts).
 *
 * Client-safe.
 *
 * @module
 */

import {
  type AgentAdapter,
  type AgentHooks,
  type AgentMessage,
  type AgentSessionSpec,
  type AgentSink,
  askUser,
  type PermissionMode,
} from "./adapter.ts";
import { ClaudeStreamParser } from "./claude-stream.ts";
import type { RevertFs } from "./changes.ts";

/** The demo's folder for paths. */
const DEMO_CWD = "/Users/demo/project";

/** The demo's files: what its agent edits and the Changes tab reverts. */
export class DemoFiles implements RevertFs {
  #files = new Map<string, string>([
    [`${DEMO_CWD}/notes.md`, "hello from a file\nsecond line\n"],
  ]);

  get(path: string): string | null {
    return this.#files.get(path) ?? null;
  }

  set(path: string, content: string): void {
    this.#files.set(path, content);
  }

  read(path: string): Promise<string | null> {
    return Promise.resolve(this.get(path));
  }

  write(path: string, content: string): Promise<void> {
    this.set(path, content);
    return Promise.resolve();
  }

  remove(path: string): Promise<void> {
    this.#files.delete(path);
    return Promise.resolve();
  }
}

/**
 * The demo's accounts (shared by a demo backend's sessions): a `login` prompt finds the backend
 * logged out once, then logged in (as after the user ran its login).
 */
export class DemoAccount {
  #failed = new Set<string>();
  #loggedIn = new Set<string>();

  /** True the first time for `backend` (it is "not logged in"), false after. */
  failOnce(backend: string): boolean {
    if (this.#failed.has(backend) || this.#loggedIn.has(backend)) return false;
    this.#failed.add(backend);
    return true;
  }

  /** The demo's fake login for `backend` finished (lib/pty-client.ts): it is logged in now. */
  login(backend: string): void {
    this.#loggedIn.add(backend);
  }

  /**
   * What `claude auth status` would say for `backend` (the login card's re-check): logged out
   * once a `login` prompt found it so, until its fake login ran.
   */
  status(backend: string): boolean {
    return this.#loggedIn.has(backend) || !this.#failed.has(backend);
  }
}

/** The demo's one past Claude Code session (the launch dialog's "Resume a past session"). */
const DEMO_PAST_CLAUDE = "demo-past-0000-4000-8000-000000000001";

/** The past session's "transcript file" lines (a day old). */
function pastLines(): string[] {
  const at = (min: number) =>
    new Date(Date.now() - 86_400_000 + min * 60_000).toISOString();
  return [
    { type: "summary", summary: "Summarise notes.md", leafUuid: "x" },
    {
      type: "user",
      timestamp: at(0),
      sessionId: DEMO_PAST_CLAUDE,
      message: { role: "user", content: "Summarise notes.md for me" },
    },
    {
      type: "assistant",
      timestamp: at(1),
      sessionId: DEMO_PAST_CLAUDE,
      message: {
        id: "msg_past_1",
        role: "assistant",
        content: [{
          type: "text",
          text: "notes.md has two lines: a greeting and a second line.",
        }],
      },
    },
  ].map((l) => JSON.stringify(l));
}

/** The demo's "transcript files": each session's lines, as Claude Code writes them. */
export class DemoHistory {
  #sessions = new Map<string, string[]>([[DEMO_PAST_CLAUDE, pastLines()]]);

  /** Every session's id and "file", newest first. */
  list(): { id: string; file: string }[] {
    return [...this.#sessions].reverse().map(([id, lines]) => ({
      id,
      file: lines.join("\n"),
    }));
  }

  append(sessionId: string, line: Record<string, unknown>): void {
    let lines = this.#sessions.get(sessionId);
    if (!lines) this.#sessions.set(sessionId, lines = []);
    lines.push(
      JSON.stringify({
        ...line,
        sessionId,
        timestamp: new Date().toISOString(),
      }),
    );
  }

  /** Session `sessionId`'s file, `undefined` when it has none. */
  file(sessionId: string): string | undefined {
    return this.#sessions.get(sessionId)?.join("\n");
  }
}

const ANSWER = [
  "## What changed",
  "",
  "I updated **notes.md** so the greeting reads *goodbye*:",
  "",
  "- the first line is replaced",
  "- nothing else moved",
  "",
  "```ts",
  'const greeting = "goodbye"; // was "hello"',
  "export function greet(name: string) {",
  "  return `${greeting}, ${name}`;",
  "}",
  "```",
  "",
  "See [the docs](https://example.com/docs) for more.",
].join("\n");

/** Words of `s` with their spaces, a few per chunk (how deltas arrive). */
function chunks(s: string, per = 3): string[] {
  const words = s.split(/(?<=\s)/);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += per) {
    out.push(words.slice(i, i + per).join(""));
  }
  return out;
}

/** A scripted Claude Code session. */
export class DemoAgentAdapter implements AgentAdapter {
  readonly label = "Claude Code (demo)";
  readonly images = true;
  #sink: AgentSink | undefined;
  #hooks: AgentHooks | undefined;
  #parser = new ClaudeStreamParser();
  #session = "";
  #spec: AgentSessionSpec | undefined;
  #turn = 0;
  /** The turn under way: its number (a new turn or an interrupt changes it). */
  #running = 0;
  #msg = 0;
  #cost = 0;
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #files: DemoFiles;
  #history: DemoHistory | undefined;
  #account: DemoAccount;
  /** The permission mode it is in (a plan approved changes it). */
  #mode: PermissionMode = "default";

  constructor(
    opts: { files?: DemoFiles; history?: DemoHistory; account?: DemoAccount } =
      {},
  ) {
    this.#files = opts.files ?? new DemoFiles();
    this.#history = opts.history;
    this.#account = opts.account ?? new DemoAccount();
  }

  // deno-lint-ignore require-await
  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    this.#spec = spec;
    this.#sink = sink;
    this.#hooks = hooks;
    this.#mode = spec.permissionMode ?? "default";
    this.#session = spec.resumeId ??
      `demo-${
        Math.random().toString(16).slice(2, 10)
      }-0000-4000-8000-000000000000`;
  }

  #line(v: Record<string, unknown>): void {
    if (!this.#sink) return;
    for (const e of this.#parser.line(JSON.stringify(v))) this.#sink.event(e);
    // The transcript file has the whole messages (its tool results' `toolUseResult`).
    if (v.type === "assistant" || v.type === "user") {
      const { tool_use_result: result, ...rest } = v;
      this.#history?.append(this.#session, {
        ...rest,
        ...(result !== undefined ? { toolUseResult: result } : {}),
      });
    }
  }

  /** The demo's edit tools on its file system: Claude Code's `tool_use_result` for them. */
  #edit(path: string, oldText: string, newText: string) {
    const original = this.#files.get(path) ?? "";
    this.#files.set(path, original.replace(oldText, () => newText));
    return {
      filePath: path,
      oldString: oldText,
      newString: newText,
      originalFile: original,
      structuredPatch: [{
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 2,
        lines: [`-${oldText}`, `+${newText}`, " second line"],
      }],
    };
  }

  #write(path: string, content: string) {
    const original = this.#files.get(path);
    this.#files.set(path, content);
    const lines = content.replace(/\n$/, "").split("\n");
    return original === null
      ? {
        type: "create",
        filePath: path,
        content,
        structuredPatch: [{
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: lines.length,
          lines: lines.map((l) => `+${l}`),
        }],
      }
      : { type: "update", filePath: path, content, originalFile: original };
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.#timers.delete(t);
        resolve();
      }, ms);
      this.#timers.add(t);
    });
  }

  async send(message: AgentMessage): Promise<void> {
    const turn = ++this.#turn;
    this.#running = turn;
    const live = () => this.#running === turn;
    const prompt = message.text.toLowerCase();
    const step = prompt.includes("slow") ? 400 : 25;
    const started = Date.now();
    const mode = this.#mode;
    this.#history?.append(this.#session, {
      type: "user",
      message: { role: "user", content: message.text },
    });
    this.#line({
      type: "system",
      subtype: "init",
      cwd: this.#spec?.cwd ?? DEMO_CWD,
      session_id: this.#session,
      model: this.#spec?.model ?? "claude-opus-5-5",
      permissionMode: mode,
      // The `/` menu's agent entries, and the header menu's MCP servers.
      slash_commands: ["compact", "context", "review", "release-notes"],
      skills: ["release-notes"],
      agents: ["code-reviewer"],
      mcp_servers: [
        { name: "qutty", status: "connected" },
        { name: "docs", status: "needs-auth" },
      ],
    });
    const msgStart = () => {
      const id = `msg_demo_${++this.#msg}`;
      this.#line({
        type: "stream_event",
        event: {
          type: "message_start",
          message: {
            id,
            role: "assistant",
            // The context grows a little with each message (the header's meter).
            usage: {
              input_tokens: 8,
              cache_creation_input_tokens: 400,
              cache_read_input_tokens: 40_000 + this.#msg * 600,
              output_tokens: 1,
            },
          },
        },
      });
      return id;
    };
    const text = async (s: string) => {
      const id = msgStart();
      this.#line({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        },
      });
      for (const c of chunks(s)) {
        if (!live()) return;
        this.#line({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: c },
          },
        });
        await this.#sleep(step / 3);
      }
      this.#line({
        type: "assistant",
        message: { id, content: [{ type: "text", text: s }] },
      });
      this.#line({
        type: "stream_event",
        event: { type: "content_block_stop", index: 0 },
      });
    };
    const tool = async (
      name: string,
      input: Record<string, unknown>,
      result: () => Promise<
        { text: string; isError?: boolean; detail?: unknown }
      >,
    ) => {
      const id = msgStart();
      const toolId = `toolu_demo_${this.#msg}`;
      this.#line({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: toolId, name, input: {} },
        },
      });
      this.#line({
        type: "assistant",
        message: {
          id,
          content: [{ type: "tool_use", id: toolId, name, input }],
        },
      });
      await this.#sleep(step);
      if (!live()) return;
      const r = await result.call(this);
      if (!live()) return;
      this.#line({
        type: "user",
        message: {
          role: "user",
          content: [{
            type: "tool_result",
            tool_use_id: toolId,
            content: r.text,
            ...(r.isError ? { is_error: true } : {}),
          }],
        },
        ...(r.detail ? { tool_use_result: r.detail } : {}),
      });
      return toolId;
    };
    const end = (isError: boolean, result: string, outputTokens: number) => {
      if (!live()) return;
      this.#running = 0;
      this.#cost += 0.0021;
      this.#line({
        type: "result",
        subtype: isError ? "error_during_execution" : "success",
        is_error: isError,
        duration_ms: Date.now() - started,
        total_cost_usd: this.#cost,
        usage: { output_tokens: outputTokens },
        modelUsage: {
          [this.#spec?.model ?? "claude-opus-5-5"]: {
            inputTokens: 8,
            outputTokens,
            cacheReadInputTokens: 40_000,
            cacheCreationInputTokens: 400,
            webSearchRequests: 0,
            costUSD: 0.0021,
            contextWindow: 200_000,
            maxOutputTokens: 64_000,
          },
        },
        result,
      });
    };

    await this.#sleep(step);
    if (!live()) return;
    if (prompt.includes("fail")) {
      return end(true, "API Error: 529 overloaded (demo)", 0);
    }
    if (prompt.includes("login")) {
      if (this.#account.failOnce("claude")) {
        const text = "Not logged in · Please run /login";
        this.#line({
          type: "assistant",
          message: {
            id: `msg_demo_${++this.#msg}`,
            content: [{ type: "text", text }],
          },
          error: "authentication_failed",
        });
        return end(true, text, 0);
      }
      await text("You are logged in now.");
      return end(false, "You are logged in now.", 9);
    }
    if (prompt.includes("limits")) {
      this.#line({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "allowed_warning",
          utilization: 0.9,
          rateLimitType: "seven_day",
          resetsAt: Math.floor(Date.now() / 1000) + 3 * 86_400,
        },
      });
      this.#line({
        type: "system",
        subtype: "api_retry",
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 2000,
        error_status: 429,
        error: "rate_limit",
      });
      await this.#sleep(step);
      if (!live()) return;
      this.#line({
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "auto", pre_tokens: 154_000 },
      });
      this.#line({ type: "future_event", detail: "demo" });
      await text("Still here after the compaction.");
      return end(false, "Still here after the compaction.", 9);
    }
    // `/compact` (Claude Code compacts, and says so), and a slash command run as text.
    if (/^\/compact\b/.test(message.text.trim())) {
      this.#line({
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "manual", pre_tokens: 52_000 },
      });
      return end(false, "", 0);
    }
    const link = /^link (\S+)$/i.exec(message.text.trim());
    if (link) {
      const answer = `Here is [the page](${link[1]}).`;
      await text(answer);
      return end(false, answer, 9);
    }
    if (prompt.includes("hello") && !prompt.includes("slow")) {
      await text("Hello! I am the demo agent.");
      return end(false, "Hello! I am the demo agent.", 9);
    }
    if (prompt.includes("question")) {
      const input = {
        questions: [
          {
            question: "Which greeting should notes.md use?",
            header: "Greeting",
            multiSelect: false,
            options: [
              { label: "hello", description: "Friendly" },
              { label: "goodbye", description: "Parting" },
            ],
          },
          {
            question: "Which files should I touch?",
            header: "Files",
            multiSelect: true,
            options: [
              { label: "notes.md", description: "The notes" },
              { label: "README.md", description: "The readme" },
            ],
          },
        ],
      };
      let said = "";
      await tool("AskUserQuestion", input, async () => {
        const answer = await askUser(this.#hooks!, {
          toolName: "AskUserQuestion",
          input,
          toolUseId: `toolu_demo_${this.#msg}`,
        });
        if (answer.decision === "deny") {
          return { text: "The user dismissed the question.", isError: true };
        }
        said = input.questions.map((q) =>
          `"${q.question}"="${(answer.answers?.[q.question] ?? []).join(", ")}"`
        ).join(", ");
        return {
          text:
            `User has answered your questions: ${said}. You can now continue with the user's answers in mind.`,
        };
      });
      if (!live()) return;
      const reply = said ? `Thanks: ${said}.` : "You dismissed the question.";
      await text(reply);
      return end(false, reply, 12);
    }
    if (prompt.includes("propose")) {
      await text("Here is my plan.");
      if (!live()) return;
      const input = {
        plan:
          "## Plan\n\n1. Read **notes.md**\n2. Change the greeting\n3. Show the diff",
      };
      let approved: PermissionMode | undefined;
      await tool("ExitPlanMode", input, async () => {
        const answer = await askUser(this.#hooks!, {
          toolName: "ExitPlanMode",
          input,
          toolUseId: `toolu_demo_${this.#msg}`,
        });
        if (answer.decision === "deny") {
          return {
            text: answer.message ?? "The user wants to keep planning.",
            isError: true,
          };
        }
        approved = answer.mode ?? "default";
        return {
          text:
            "User has approved your plan. You can now start coding. Start with updating your todo list if applicable",
        };
      });
      if (!live()) return;
      if (approved) {
        // Claude Code says the mode it goes on in.
        this.#mode = approved;
        this.#line({
          type: "system",
          subtype: "status",
          status: null,
          permissionMode: approved,
        });
        await text(`Approved: going ahead in ${approved} mode.`);
        return end(false, "Approved.", 12);
      }
      await text("I'll keep planning.");
      return end(false, "Kept planning.", 8);
    }
    if (prompt.includes("todo")) {
      const steps = [
        ["Read notes.md", "Reading notes.md"],
        ["Change the greeting", "Changing the greeting"],
        ["Check the diff", "Checking the diff"],
      ];
      for (let done = 0; done <= steps.length; done++) {
        const todos = steps.map(([content, activeForm], i) => ({
          content,
          activeForm,
          status: i < done
            ? "completed"
            : i === done
            ? "in_progress"
            : "pending",
        }));
        await tool("TodoWrite", { todos }, () =>
          Promise.resolve({
            text:
              "Todos have been modified successfully. Ensure that you continue to use the todo list to track your progress.",
          }));
        if (!live()) return;
        await this.#sleep(step * 2);
        if (!live()) return;
      }
      await text("All three steps are done.");
      return end(false, "All three steps are done.", 20);
    }
    if (prompt.includes("subagent")) {
      const input = {
        description: "Count the lines",
        prompt: "Count the lines in notes.md",
        subagent_type: "general-purpose",
      };
      await tool("Task", input, async () => {
        const parent = `toolu_demo_${this.#msg}`;
        const sub = (v: Record<string, unknown>) =>
          this.#line({ ...v, parent_tool_use_id: parent });
        sub({
          type: "user",
          message: { role: "user", content: input.prompt },
        });
        sub({
          type: "assistant",
          message: {
            id: `msg_demo_sub_${this.#msg}_1`,
            content: [
              { type: "thinking", thinking: "I should read the file." },
              { type: "text", text: "Reading notes.md." },
            ],
          },
        });
        await this.#sleep(step);
        const readId = `toolu_demo_sub_${this.#msg}`;
        sub({
          type: "assistant",
          message: {
            id: `msg_demo_sub_${this.#msg}_2`,
            content: [{
              type: "tool_use",
              id: readId,
              name: "Read",
              input: { file_path: `${DEMO_CWD}/notes.md` },
            }],
          },
        });
        await this.#sleep(step);
        sub({
          type: "user",
          message: {
            role: "user",
            content: [{
              type: "tool_result",
              tool_use_id: readId,
              content: "1\thello from a file\n2\tsecond line",
            }],
          },
          tool_use_result: { type: "text", file: { numLines: 2 } },
        });
        await this.#sleep(step);
        return { text: "notes.md has 2 lines." };
      });
      if (!live()) return;
      await text("The subagent says notes.md has 2 lines.");
      return end(false, "notes.md has 2 lines.", 14);
    }
    // Thinking (empty text, as Claude Code shows it), with a token estimate.
    const thinkId = msgStart();
    this.#line({
      type: "stream_event",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      },
    });
    this.#line({
      type: "system",
      subtype: "thinking_tokens",
      estimated_tokens: 120,
    });
    this.#line({
      type: "stream_event",
      event: { type: "content_block_stop", index: 0 },
    });
    void thinkId;
    await text("I'll read the notes first.");
    if (!live()) return;
    await tool(
      "Read",
      { file_path: `${DEMO_CWD}/notes.md` },
      () =>
        Promise.resolve({
          text: "1\thello from a file\n2\tsecond line\n3\t",
          detail: { type: "text", file: { numLines: 3 } },
        }),
    );
    if (!live()) return;
    await tool(
      "Grep",
      { pattern: "hello", path: DEMO_CWD },
      () => Promise.resolve({ text: "notes.md" }),
    );
    if (!live()) return;
    if (prompt.includes("plan") || mode === "plan") {
      // Looks only: no edit, nothing to ask.
      await text("The greeting is on the first line of notes.md.");
      return end(false, "The greeting is on the first line.", 64);
    }
    // Asks in the default mode (accept edits and bypass do not ask for edits).
    const ask = async (toolName: string, input: Record<string, unknown>) =>
      mode === "acceptEdits" || mode === "bypassPermissions" ||
      await this.#hooks!.approve({
          toolName,
          input,
          toolUseId: `toolu_demo_${this.#msg}`,
        }) !== "deny";
    const denied = {
      text: "The user denied this tool call in Qutty.",
      isError: true,
    };
    // The greeting flips each time (an edit whose text is gone would fail, as Claude Code's does).
    const greeting = (this.#files.get(`${DEMO_CWD}/notes.md`) ?? "").includes(
        "goodbye from a file",
      )
      ? ["goodbye from a file", "hello from a file"]
      : ["hello from a file", "goodbye from a file"];
    const editInput = {
      file_path: `${DEMO_CWD}/notes.md`,
      old_string: greeting[0],
      new_string: greeting[1],
    };
    let allowed = false;
    await tool("Edit", editInput, async () => {
      allowed = await ask("Edit", editInput);
      return allowed
        ? {
          text: `The file ${DEMO_CWD}/notes.md has been updated successfully.`,
          detail: this.#edit(
            editInput.file_path,
            editInput.old_string,
            editInput.new_string,
          ),
        }
        : denied;
    });
    if (!live()) return;
    if (prompt.includes("write")) {
      const writeInput = {
        file_path: `${DEMO_CWD}/summary.md`,
        content: "# Summary\n\nThe greeting now says goodbye.\n",
      };
      await tool(
        "Write",
        writeInput,
        async () =>
          await ask("Write", writeInput)
            ? {
              text: `File created successfully at: ${writeInput.file_path}`,
              detail: this.#write(writeInput.file_path, writeInput.content),
            }
            : denied,
      );
      if (!live()) return;
    }
    await tool(
      "Bash",
      { command: "git diff --stat", description: "Show the change" },
      () =>
        Promise.resolve({
          text: allowed
            ? " notes.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)"
            : "",
          detail: {
            stdout: allowed
              ? " notes.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)"
              : "",
            stderr: "",
            interrupted: false,
          },
        }),
    );
    if (!live()) return;
    await text(allowed ? ANSWER : "You denied the edit, so nothing changed.");
    end(false, allowed ? ANSWER : "Nothing changed.", allowed ? 214 : 12);
  }

  // deno-lint-ignore require-await
  async interrupt(): Promise<void> {
    if (!this.#running) return;
    this.#running = 0;
    this.#line({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "text", text: "[Request interrupted by user]" }],
      },
    });
    this.#line({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      duration_ms: 0,
      total_cost_usd: this.#cost,
      usage: { output_tokens: 0 },
    });
  }

  stop(): void {
    this.#running = 0;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
    this.#sink = undefined;
  }
}
