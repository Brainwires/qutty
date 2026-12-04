/**
 * The demo backend's Codex (plain-browser development and the e2e suite): the real client
 * (lib/agent/codex-app-server.ts) talking to a scripted `codex app-server` in the page, so the
 * demo drives the tile exactly as a real Codex session's JSON-RPC would:
 *
 * - any prompt: reasoning, a line of text, `cat notes.md` (a read: a `Read` row), a file change
 *   to `notes.md` that asks for approval (Allow applies it, Deny declines it), `git diff --stat`,
 *   and a markdown answer, then the turn's end;
 * - a prompt with `slow`: the same, a step every 400 ms (time to interrupt it);
 * - a prompt with `fail`: the turn fails (`turn.status: failed`);
 * - a prompt with `hello`: a one-line answer, no tools;
 * - a prompt with `login`: the first time (per {@linkcode DemoAccount}), a 401 (`error` and a
 *   failed turn with `codexErrorInfo: unauthorized`): the login card; again (Retry), an answer;
 * - a prompt with `limits`: `account/rateLimits/updated` (91% of the weekly window), an `error`
 *   that will retry (`rateLimitExceeded`), `thread/compacted`, a notification the client does not
 *   know, a `warning`, then an answer;
 * - a prompt with `plan`: `turn/plan/updated` three times as its steps move on (the checklist),
 *   a `plan` item (a plan card), then an answer;
 * - a prompt with `question`: `item/tool/requestUserInput` (one question with two options and
 *   Other), then an answer saying what was picked;
 * - a prompt with `subagent`: a `collabAgentToolCall` (`spawnAgent`) whose thread runs a command
 *   and says something, nested under it, then an answer.
 *
 * Commands stream their output (`item/commandExecution/outputDelta`, a line at a time). An
 * accepted file change is applied to the demo's files ({@linkcode DemoFiles}, shared with the
 * Claude Code demo), so the Changes tab's Revert takes it back by its diff.
 *
 * `account/read` answers a ChatGPT account, `account/rateLimits/read` a window 12% used, and each
 * turn's `thread/tokenUsage/updated` has the context window (the header's meter).
 * `mcpServerStatus/list` answers two servers; `thread/list` one past thread, whose turns
 * `thread/resume` returns when asked for them; `thread/compact/start` runs a compaction turn.
 *
 * Client-safe.
 *
 * @module
 */

import type {
  AgentAdapter,
  AgentHooks,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
} from "./adapter.ts";
import { CodexAppServer } from "./codex-app-server.ts";
import type { PastSession } from "./past-sessions.ts";
import { DemoAccount, DemoFiles } from "./demo.ts";

/** The demo's folder for paths. */
const DEMO_CWD = "/Users/demo/project";

/** The greeting's change: `from` to `to` on the first line (the Claude Code demo's too). */
const diffOf = (from: string, to: string) =>
  [
    "@@ -1,2 +1,2 @@",
    `-${from}`,
    `+${to}`,
    " second line",
  ].join("\n");

/** The plan's steps (a prompt with `plan`). */
const PLAN_STEPS = ["Read notes.md", "Change the greeting", "Check the diff"];

type Json = Record<string, unknown>;

/** The demo's one past thread (the launch dialog's "Resume a past session"). */
export const DEMO_PAST_THREAD = "019a0000-0000-7000-8000-0000000000aa";

/** The past thread's turns, as `thread/resume` reports them (`excludeTurns: false`). */
function pastTurns(): Json[] {
  return [{
    id: "turn-past-1",
    status: "completed",
    durationMs: 1200,
    startedAt: Math.floor(Date.now() / 1000) - 7200,
    items: [
      {
        type: "userMessage",
        id: "past-u1",
        content: [{ type: "text", text: "What does notes.md say?" }],
      },
      {
        type: "commandExecution",
        id: "past-c1",
        command: "cat notes.md",
        cwd: DEMO_CWD,
        status: "completed",
        commandActions: [{ type: "read", path: "notes.md", name: "notes.md" }],
        aggregatedOutput: "hello from a file\nsecond line\n",
        exitCode: 0,
      },
      {
        type: "agentMessage",
        id: "past-a1",
        text: "It says **hello from a file**, then a second line.",
      },
    ],
  }];
}

/**
 * A scripted `codex app-server`: give it the client's lines (`receive`), it answers through
 * `out` (each line as the server would print it). Also the unit tests' fake server.
 */
export class FakeCodexServer {
  #out: (line: string) => void;
  #thread = "019a0000-0000-7000-8000-00000000c0de";
  #turn = 0;
  /** The turn under way (its id; a new turn or an interrupt changes it). */
  #running: string | undefined;
  #next = 1000;
  #waiting = new Map<number, (result: Json) => void>();
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #tokens = 0;
  /** Every request the client made, in order (tests read it). */
  readonly requests: { method: string; params: Json }[] = [];
  /** Answer `thread/resume` with this error (tests). */
  resumeError: string | undefined;
  /** `account/read` says no one is logged in (tests). */
  loggedOut = false;
  #account: DemoAccount;
  #files: DemoFiles;

  constructor(
    out: (line: string) => void,
    account = new DemoAccount(),
    files = new DemoFiles(),
  ) {
    this.#out = out;
    this.#account = account;
    this.#files = files;
  }

  #send(v: unknown): void {
    this.#out(JSON.stringify(v));
  }

  #notify(method: string, params: Json): void {
    this.#send({ method, params, emittedAtMs: Date.now() });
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

  /** Ask the client (an approval); its answer. */
  #ask(method: string, params: Json): Promise<Json> {
    const id = ++this.#next;
    const answer = new Promise<Json>((r) => this.#waiting.set(id, r));
    this.#send({ id, method, params });
    return answer;
  }

  /** One line from the client. */
  receive(line: string): void {
    const msg = JSON.parse(line) as Json;
    const id = msg.id as number | undefined;
    const method = msg.method as string | undefined;
    if (!method) {
      // The answer to one of our requests.
      const r = id !== undefined ? this.#waiting.get(id) : undefined;
      if (r && id !== undefined) {
        this.#waiting.delete(id);
        r((msg.result ?? {}) as Json);
      }
      return;
    }
    const params = (msg.params ?? {}) as Json;
    this.requests.push({ method, params });
    if (id === undefined) return; // `initialized`
    const ok = (result: unknown) => this.#send({ id, result });
    switch (method) {
      case "initialize":
        return ok({
          userAgent: "qutty/0.0.0-demo",
          codexHome: "/Users/demo/.codex",
          platformFamily: "unix",
          platformOs: "macos",
        });
      case "model/list":
        return ok({
          data: [
            { id: "gpt-demo", displayName: "GPT Demo", hidden: false },
            {
              id: "gpt-demo-mini",
              displayName: "GPT Demo Mini",
              hidden: false,
            },
            { id: "internal", displayName: "Internal", hidden: true },
          ],
          nextCursor: null,
        });
      case "account/read":
        return ok(
          this.loggedOut ? { account: null, requiresOpenaiAuth: true } : {
            account: {
              type: "chatgpt",
              email: "demo@example.com",
              planType: "plus",
              workspaceName: null,
            },
            requiresOpenaiAuth: true,
          },
        );
      case "account/rateLimits/read":
        return ok({
          rateLimits: {
            limitId: "codex",
            primary: {
              usedPercent: 12,
              windowDurationMins: 300,
              resetsAt: Math.floor(Date.now() / 1000) + 3600,
            },
            secondary: null,
            rateLimitReachedType: null,
          },
        });
      case "thread/list":
        return ok({
          data: [{
            id: DEMO_PAST_THREAD,
            name: null,
            preview: "What does notes.md say?",
            createdAt: Math.floor(Date.now() / 1000) - 7300,
            updatedAt: Math.floor(Date.now() / 1000) - 7200,
            cwd: (params.cwd as string | undefined) ?? DEMO_CWD,
            ephemeral: false,
          }],
          nextCursor: null,
        });
      case "mcpServerStatus/list":
        return ok({
          data: [
            {
              name: "qutty",
              runtimeStatus: "connected",
              authStatus: "unsupported",
            },
            { name: "docs", runtimeStatus: "failed", authStatus: "unknown" },
          ],
          nextCursor: null,
        });
      case "thread/compact/start": {
        ok({});
        const turnId = `turn-${++this.#turn}`;
        this.#notify("turn/started", {
          threadId: this.#thread,
          turn: { id: turnId, status: "inProgress", items: [] },
        });
        this.#notify("thread/compacted", { threadId: this.#thread, turnId });
        this.#notify("turn/completed", {
          threadId: this.#thread,
          turn: { id: turnId, status: "completed", error: null, durationMs: 3 },
        });
        return;
      }
      case "thread/start":
      case "thread/resume": {
        let turns: Json[] | undefined;
        if (method === "thread/resume") {
          if (this.resumeError) {
            return this.#send({
              id,
              error: { code: -32600, message: this.resumeError },
            });
          }
          this.#thread = String(params.threadId);
          if (
            params.excludeTurns === false && this.#thread === DEMO_PAST_THREAD
          ) {
            turns = pastTurns();
          }
        }
        return ok({
          thread: { id: this.#thread, ...(turns ? { turns } : {}) },
          model: (params.model as string | undefined) ?? "gpt-demo",
          cwd: (params.cwd as string | undefined) ?? DEMO_CWD,
        });
      }
      case "turn/start": {
        const turnId = `turn-${++this.#turn}`;
        this.#running = turnId;
        ok({ turn: { id: turnId, status: "inProgress", items: [] } });
        const input = Array.isArray(params.input) ? params.input : [];
        const text = input.map((i) => (i as Json).text ?? "").join(" ");
        void this.#script(turnId, String(text));
        return;
      }
      case "turn/interrupt": {
        ok({});
        const turnId = String(params.turnId);
        if (this.#running !== turnId) return;
        this.#running = undefined;
        for (const r of this.#waiting.values()) r({ decision: "cancel" });
        this.#waiting.clear();
        this.#notify("turn/completed", {
          threadId: this.#thread,
          turn: {
            id: turnId,
            status: "interrupted",
            error: null,
            durationMs: 5,
          },
        });
        return;
      }
      default:
        return this.#send({
          id,
          error: { code: -32601, message: `no method ${method}` },
        });
    }
  }

  async #script(turnId: string, prompt: string): Promise<void> {
    const live = () => this.#running === turnId;
    const lower = prompt.toLowerCase();
    const step = lower.includes("slow") ? 400 : 20;
    const threadId = this.#thread;
    const base = { threadId, turnId };
    let item = 0;
    const id = () => `item-${turnId}-${++item}`;
    const message = async (text: string) => {
      const itemId = id();
      this.#notify("item/started", {
        ...base,
        item: { type: "agentMessage", id: itemId, text: "" },
      });
      for (const word of text.split(/(?<=\s)/)) {
        if (!live()) return;
        this.#notify("item/agentMessage/delta", {
          ...base,
          itemId,
          delta: word,
        });
        await this.#sleep(step / 4);
      }
      this.#notify("item/completed", {
        ...base,
        item: { type: "agentMessage", id: itemId, text },
      });
    };
    const command = async (
      command: string,
      output: string,
      actions: Json[] = [],
    ) => {
      const itemId = id();
      const item = {
        type: "commandExecution",
        id: itemId,
        command,
        cwd: DEMO_CWD,
        commandActions: actions,
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
      };
      this.#notify("item/started", { ...base, item });
      // The output streams a line at a time.
      for (const line of output.split(/(?<=\n)/).filter(Boolean)) {
        await this.#sleep(step);
        if (!live()) return;
        this.#notify("item/commandExecution/outputDelta", {
          ...base,
          itemId,
          delta: line,
        });
      }
      await this.#sleep(step);
      if (!live()) return;
      this.#notify("item/completed", {
        ...base,
        item: {
          ...item,
          status: "completed",
          aggregatedOutput: output,
          exitCode: 0,
          durationMs: step,
        },
      });
    };
    const end = (status: "completed" | "failed", error?: string) => {
      if (!live()) return;
      this.#running = undefined;
      this.#tokens += status === "completed" ? 180 : 0;
      this.#notify("thread/tokenUsage/updated", {
        ...base,
        tokenUsage: {
          total: { outputTokens: this.#tokens },
          last: { outputTokens: 180, totalTokens: 64_000 + this.#tokens },
          modelContextWindow: 256_000,
        },
      });
      this.#notify("turn/completed", {
        threadId,
        turn: {
          id: turnId,
          status,
          error: error ? { message: error } : null,
          durationMs: 1200,
        },
      });
    };

    this.#notify("turn/started", {
      threadId,
      turn: { id: turnId, status: "inProgress" },
    });
    await this.#sleep(step);
    if (!live()) return;
    if (lower.includes("fail")) {
      return end("failed", "stream disconnected before completion (demo)");
    }
    if (lower.includes("hello") && !lower.includes("slow")) {
      await message("Hello! I am the demo Codex.");
      return end("completed");
    }
    if (lower.includes("login")) {
      if (this.#account.failOnce("codex")) {
        const error = {
          message: "401 Unauthorized: you are not logged in (demo)",
          codexErrorInfo: "unauthorized",
          additionalDetails: null,
        };
        this.#notify("error", { ...base, error, willRetry: false });
        if (!live()) return;
        this.#running = undefined;
        this.#notify("turn/completed", {
          threadId,
          turn: { id: turnId, status: "failed", error, durationMs: 300 },
        });
        return;
      }
      await message("You are logged in now.");
      return end("completed");
    }
    if (lower.includes("limits")) {
      this.#notify("account/rateLimits/updated", {
        rateLimits: {
          limitId: "codex",
          primary: null,
          secondary: {
            usedPercent: 91,
            windowDurationMins: 10080,
            resetsAt: Math.floor(Date.now() / 1000) + 3 * 86_400,
          },
          rateLimitReachedType: null,
        },
      });
      this.#notify("error", {
        ...base,
        error: {
          message: "Rate limit reached; retrying (demo)",
          codexErrorInfo: "rateLimitExceeded",
          additionalDetails: null,
        },
        willRetry: true,
      });
      await this.#sleep(step);
      if (!live()) return;
      this.#notify("thread/compacted", { ...base });
      this.#notify("thread/futureThing", { ...base });
      this.#notify("warning", {
        threadId,
        message: "Demo warning: the sandbox is read-only",
      });
      await message("Still here after the compaction.");
      return end("completed");
    }
    if (lower.includes("plan")) {
      const plan = (done: number) =>
        this.#notify("turn/plan/updated", {
          ...base,
          explanation: null,
          plan: PLAN_STEPS.map((s, i) => ({
            step: s,
            status: i < done
              ? "completed"
              : i === done
              ? "inProgress"
              : "pending",
          })),
        });
      plan(0);
      await message("Reading the notes first.");
      for (let done = 1; done <= PLAN_STEPS.length; done++) {
        await this.#sleep(step * 2);
        if (!live()) return;
        plan(done);
      }
      const planId = id();
      const text = PLAN_STEPS.map((s, i) => `${i + 1}. ${s}`).join("\n");
      this.#notify("item/started", {
        ...base,
        item: { type: "plan", id: planId, text: "" },
      });
      this.#notify("item/completed", {
        ...base,
        item: { type: "plan", id: planId, text: `## The plan\n\n${text}` },
      });
      await message("That is the plan.");
      return end("completed");
    }
    if (lower.includes("question")) {
      const answer = await this.#ask("item/tool/requestUserInput", {
        ...base,
        itemId: id(),
        isBlocking: true,
        questions: [{
          id: "color",
          header: "Colour",
          question: "Which colour should the greeting be?",
          isOther: true,
          isSecret: false,
          options: [
            { label: "Green", description: "Calm" },
            { label: "Blue", description: "Cool" },
          ],
        }],
      });
      if (!live()) return;
      const answers = (answer.answers ?? {}) as Record<
        string,
        { answers?: string[] }
      >;
      const picked = answers.color?.answers?.join(", ");
      await message(picked ? `You picked ${picked}.` : "You did not answer.");
      return end("completed");
    }
    if (lower.includes("subagent")) {
      const child = "019a0000-0000-7000-8000-0000000c41d0";
      const callId = id();
      const call = {
        type: "collabAgentToolCall",
        id: callId,
        tool: "spawnAgent",
        status: "inProgress",
        senderThreadId: threadId,
        receiverThreadIds: [child],
        prompt: "Count the lines in notes.md",
        model: null,
        reasoningEffort: null,
        agentsStates: {},
      };
      this.#notify("item/started", { ...base, item: call });
      const sub = { threadId: child, turnId: `${turnId}-sub` };
      const cmd = {
        type: "commandExecution",
        id: "item-sub-1",
        command: "wc -l notes.md",
        cwd: DEMO_CWD,
        commandActions: [],
        status: "inProgress",
        aggregatedOutput: null,
        exitCode: null,
      };
      this.#notify("item/started", { ...sub, item: cmd });
      await this.#sleep(step);
      if (!live()) return;
      this.#notify("item/completed", {
        ...sub,
        item: {
          ...cmd,
          status: "completed",
          aggregatedOutput: "2 notes.md\n",
          exitCode: 0,
        },
      });
      this.#notify("item/completed", {
        ...sub,
        item: {
          type: "agentMessage",
          id: "item-sub-2",
          text: "notes.md has 2 lines.",
        },
      });
      await this.#sleep(step);
      if (!live()) return;
      this.#notify("item/completed", {
        ...base,
        item: {
          ...call,
          status: "completed",
          agentsStates: {
            [child]: { status: "completed", message: "notes.md has 2 lines." },
          },
        },
      });
      await message("The sub-agent says notes.md has 2 lines.");
      return end("completed");
    }
    const reasoning = id();
    this.#notify("item/started", {
      ...base,
      item: { type: "reasoning", id: reasoning, summary: [], content: [] },
    });
    this.#notify("item/reasoning/summaryTextDelta", {
      ...base,
      itemId: reasoning,
      delta: "Looking at notes.md",
      summaryIndex: 0,
    });
    this.#notify("item/completed", {
      ...base,
      item: {
        type: "reasoning",
        id: reasoning,
        summary: ["Looking at notes.md"],
        content: [],
      },
    });
    await message("I'll read the notes first.");
    if (!live()) return;
    await command("cat notes.md", "hello from a file\nsecond line\n", [
      {
        type: "read",
        command: "cat notes.md",
        name: "notes.md",
        path: `${DEMO_CWD}/notes.md`,
      },
    ]);
    if (!live()) return;
    const changeId = id();
    const path = `${DEMO_CWD}/notes.md`;
    // The greeting flips each time (as the Claude Code demo's does).
    const [from, to] = (this.#files.get(path) ?? "").includes(
        "goodbye from a file",
      )
      ? ["goodbye from a file", "hello from a file"]
      : ["hello from a file", "goodbye from a file"];
    const change = {
      type: "fileChange",
      id: changeId,
      changes: [{
        path,
        kind: { type: "update", move_path: null },
        diff: diffOf(from, to),
      }],
      status: "inProgress",
    };
    this.#notify("item/started", { ...base, item: change });
    const answer = await this.#ask("item/fileChange/requestApproval", {
      ...base,
      itemId: changeId,
      startedAtMs: Date.now(),
      reason: null,
    });
    if (!live()) return;
    const accepted = answer.decision === "accept" ||
      answer.decision === "acceptForSession";
    if (accepted) {
      const now = this.#files.get(path);
      if (now !== null) this.#files.set(path, now.replace(from, () => to));
    }
    this.#notify("item/completed", {
      ...base,
      item: { ...change, status: accepted ? "completed" : "declined" },
    });
    await this.#sleep(step);
    if (!live()) return;
    await command(
      "git diff --stat",
      accepted ? " notes.md | 2 +-\n 1 file changed\n" : "",
    );
    if (!live()) return;
    await message(
      accepted
        ? "## Done\n\nI changed **notes.md** so the greeting reads *goodbye*."
        : "You declined the change, so nothing changed.",
    );
    end("completed");
  }

  /** Stop every scripted step. */
  stop(): void {
    this.#running = undefined;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }
}

/** A scripted Codex session: the real client over {@linkcode FakeCodexServer}. */
export class DemoCodexAdapter implements AgentAdapter {
  readonly label = "Codex (demo)";
  readonly images = true;
  #client: CodexAppServer | undefined;
  #server: FakeCodexServer | undefined;
  #account: DemoAccount;
  #files: DemoFiles;

  constructor(opts: { account?: DemoAccount; files?: DemoFiles } = {}) {
    this.#account = opts.account ?? new DemoAccount();
    this.#files = opts.files ?? new DemoFiles();
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    let client: CodexAppServer | undefined = undefined;
    // The server answers on a later tick, as a process would.
    const server = new FakeCodexServer(
      (line) => queueMicrotask(() => client?.line(line)),
      this.#account,
      this.#files,
    );
    client = new CodexAppServer({
      write: (line) => {
        queueMicrotask(() => server.receive(line));
        return Promise.resolve();
      },
      sink,
      hooks,
    });
    this.#server = server;
    this.#client = client;
    await client.open(spec);
  }

  send(message: AgentMessage): Promise<void> {
    if (!this.#client) {
      return Promise.reject(new Error("the session is not running"));
    }
    return this.#client.send(message);
  }

  interrupt(): Promise<void> {
    return this.#client?.interrupt() ?? Promise.resolve();
  }

  stop(): void {
    this.#server?.stop();
    this.#client?.close("stopped");
    this.#client = undefined;
  }

  /** The demo's past threads, through the real client's `thread/list`. */
  async listThreads(cwd: string): Promise<PastSession[]> {
    let client: CodexAppServer | undefined = undefined;
    const server = new FakeCodexServer(
      (line) => queueMicrotask(() => client?.line(line)),
      this.#account,
      this.#files,
    );
    client = new CodexAppServer({
      write: (line) => {
        queueMicrotask(() => server.receive(line));
        return Promise.resolve();
      },
      sink: { event: () => {} },
      hooks: { approve: () => Promise.resolve("deny") },
    });
    try {
      return await client.listThreads(cwd);
    } finally {
      server.stop();
      client.close("stopped");
    }
  }
}
