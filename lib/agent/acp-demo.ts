/**
 * The demo backend's ACP agent (plain-browser development and the e2e suite; Coding ▸
 * Antigravity's tiles there): the real client (lib/agent/acp.ts) talking to a scripted Agent
 * Client Protocol agent in the page, so the demo drives the tile exactly as a real agent's
 * JSON-RPC would:
 *
 * - any prompt: a thought, a line of text, a `read` of `notes.md`, a plan of three entries, an
 *   `edit` of `notes.md` with its diff that asks for permission (`allow_once`, `allow_always`,
 *   `reject_once`, `reject_always`: Allow applies it, Deny refuses it), `git diff --stat`, the
 *   plan finished, and a markdown answer, then the prompt's answer (`end_turn`, with usage);
 * - in mode `accept-edits` or `auto` the edit does not ask; in mode `plan` there is only the
 *   plan and a line of text;
 * - a prompt with `slow`: the same, a step every 400 ms (time to interrupt it);
 * - a prompt with `fail`: the prompt is answered with an error;
 * - a prompt with `hello`: a one-line answer, no tools;
 * - a prompt with `login`: the first time (per {@linkcode DemoAccount}), error -32000
 *   ("Authentication required"): the login card; again (Retry), an answer;
 * - a prompt with `limits`: a `usage_update` (the context meter), a `session/update` kind, a
 *   notification and a request the client does not know, then an answer;
 * - a prompt with `question`: `elicitation/create`, a form (a colour to pick, a note), then an
 *   answer saying what came back;
 * - a prompt with `subagent`: a `subagent_update` announcing a child session, the child's own
 *   updates (a thought, a read, a line), the child idle, then an answer.
 *
 * `session/list` lists one past session; `session/load` replays a prompt and an answer.
 * `session/new` answers four modes (`default`, `accept-edits`, `plan`, `auto`) and two config
 * options (the model and the thinking level), then sends its slash commands; `session/set_mode`
 * and `session/set_config_option` change them while the session runs.
 *
 * Client-safe.
 *
 * @module
 */

import type {
  AgentAdapter,
  AgentHooks,
  AgentLivePatch,
  AgentMessage,
  AgentSessionSpec,
  AgentSink,
} from "./adapter.ts";
import { ACP_AUTH_REQUIRED, ACP_PROTOCOL_VERSION, AcpClient } from "./acp.ts";
import { DemoAccount } from "./demo.ts";
import type { PastSession } from "./past-sessions.ts";

/** The demo's folder for paths. */
const DEMO_CWD = "/Users/demo/project";

const OLD_NOTES = "hello from a file\nsecond line\n";
const NEW_NOTES = "goodbye from a file\nsecond line\n";

type Json = Record<string, unknown>;

/** The demo agent's one past session (the launch dialog's "Resume a past session"). */
export const DEMO_PAST_SESSION = "demo-acp-past-0000-0001";

const MODES = [
  {
    id: "default",
    name: "Default",
    description: "Asks before edits and commands",
  },
  {
    id: "accept-edits",
    name: "Accept Edits",
    description: "Edits files without asking",
  },
  { id: "plan", name: "Plan", description: "Looks and plans only" },
  {
    id: "auto",
    name: "Auto",
    description: "Edits in the folder and runs commands in its sandbox",
  },
];

const PERMISSION_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
  { optionId: "reject-always", name: "Never allow", kind: "reject_always" },
];

/** What the client answered one of the agent's requests with. */
export interface FakeAcpReply {
  method: string;
  result?: Json;
  error?: Json;
}

/**
 * A scripted ACP agent: give it the client's lines (`receive`), it answers through `out` (each
 * line as the agent would print it). Also the unit tests' fake agent.
 */
export class FakeAcpAgent {
  #out: (line: string) => void;
  #session = "5e551000-0000-4000-8000-0000000000ac";
  #mode = "default";
  #model = "gemini-demo-pro";
  #thinking = "medium";
  /** The prompt under way (its request id; an answer or a cancel clears it). */
  #running: number | undefined;
  #next = 5000;
  #waiting = new Map<number, { method: string; resolve(r: Json): void }>();
  #timers = new Set<ReturnType<typeof setTimeout>>();
  #account: DemoAccount;
  /** Every request and notification the client sent, in order (tests read it). */
  readonly requests: { method: string; params: Json }[] = [];
  /** The client's answers to the agent's requests, in order (tests read it). */
  readonly replies: FakeAcpReply[] = [];
  /** Answer `session/resume` and `session/load` with this error (tests). */
  resumeError: string | undefined;
  /** `session/new` and `session/prompt` say no one is logged in (tests). */
  loggedOut = false;
  /** Offer `session/resume` (else only `session/load`, which replays its history first). */
  resume = true;
  /** Answer `session/new` with the older `models` state instead of config options. */
  legacyModels = false;

  constructor(out: (line: string) => void, account = new DemoAccount()) {
    this.#out = out;
    this.#account = account;
  }

  #send(v: Json): void {
    this.#out(JSON.stringify({ jsonrpc: "2.0", ...v }));
  }

  /** A `session/update`. */
  update(update: Json): void {
    this.#send({
      method: "session/update",
      params: { sessionId: this.#session, update },
    });
  }

  /** Any notification (tests send ones the client does not know). */
  notify(method: string, params: Json): void {
    this.#send({ method, params });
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

  /** Ask the client (a permission, a file); its answer (`{}` for an error). */
  ask(method: string, params: Json): Promise<Json> {
    const id = ++this.#next;
    const answer = new Promise<Json>((resolve) =>
      this.#waiting.set(id, { method, resolve })
    );
    this.#send({ id, method, params });
    return answer;
  }

  #configOptions(): Json[] {
    return [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: this.#model,
        options: [
          { value: "gemini-demo-pro", name: "Gemini Demo Pro" },
          { value: "gemini-demo-flash", name: "Gemini Demo Flash" },
        ],
      },
      {
        id: "thinking_level",
        name: "Thinking level",
        category: "thought_level",
        type: "select",
        currentValue: this.#thinking,
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ];
  }

  #sessionState(): Json {
    return {
      modes: { currentModeId: this.#mode, availableModes: MODES },
      ...(this.legacyModels
        ? {
          models: {
            currentModelId: this.#model,
            availableModels: [
              { modelId: "gemini-demo-pro", name: "Gemini Demo Pro" },
              { modelId: "gemini-demo-flash", name: "Gemini Demo Flash" },
            ],
          },
        }
        : { configOptions: this.#configOptions() }),
    };
  }

  /** What a new or restored session says of itself right after its answer. */
  #announce(): void {
    this.update({
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "plan", description: "Plan before changing anything" },
        {
          name: "compact",
          description: "Shrink the conversation",
          input: { hint: "what to keep" },
        },
      ],
    });
    this.update({ sessionUpdate: "usage_update", used: 1200, size: 1_000_000 });
  }

  /** One line from the client. */
  receive(line: string): void {
    const msg = JSON.parse(line) as Json;
    const id = msg.id as number | undefined;
    const method = msg.method as string | undefined;
    if (!method) {
      // The answer to one of our requests.
      const w = id !== undefined ? this.#waiting.get(id) : undefined;
      if (w && id !== undefined) {
        this.#waiting.delete(id);
        this.replies.push({
          method: w.method,
          ...(msg.result !== undefined ? { result: msg.result as Json } : {}),
          ...(msg.error !== undefined ? { error: msg.error as Json } : {}),
        });
        w.resolve((msg.result ?? {}) as Json);
      }
      return;
    }
    const params = (msg.params ?? {}) as Json;
    this.requests.push({ method, params });
    if (id === undefined) {
      if (method === "session/cancel") this.#cancel();
      return;
    }
    const ok = (result: unknown) => this.#send({ id, result });
    const fail = (code: number, message: string) =>
      this.#send({ id, error: { code, message } });
    switch (method) {
      case "initialize":
        return ok({
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, embeddedContext: true },
            sessionCapabilities: this.resume ? { resume: {}, list: {} } : {},
          },
          authMethods: [{
            id: "terminal-login",
            name: "Log in with Google",
            type: "terminal",
            args: ["acp", "--login"],
          }],
          agentInfo: { name: "demo-acp", title: "Demo ACP", version: "0.0.0" },
        });
      case "session/new":
        if (this.loggedOut) {
          return fail(ACP_AUTH_REQUIRED, "Authentication required");
        }
        ok({ sessionId: this.#session, ...this.#sessionState() });
        return this.#announce();
      case "session/list":
        return ok({
          sessions: [{
            sessionId: DEMO_PAST_SESSION,
            cwd: (params.cwd as string | undefined) ?? DEMO_CWD,
            title: "Tidy up notes.md",
            updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
          }],
          nextCursor: null,
        });
      case "session/resume":
      case "session/load":
        if (this.resumeError) return fail(-32002, this.resumeError);
        this.#session = String(params.sessionId);
        if (method === "session/load") {
          // The history, replayed before the answer.
          this.update({
            sessionUpdate: "user_message_chunk",
            content: { type: "text", text: "an earlier prompt" },
          });
          this.update({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "an earlier answer" },
          });
        }
        ok(this.#sessionState());
        return this.#announce();
      case "session/set_mode":
        if (!MODES.some((m) => m.id === params.modeId)) {
          return fail(-32602, `no mode ${String(params.modeId)}`);
        }
        this.#mode = String(params.modeId);
        ok({});
        return this.update({
          sessionUpdate: "current_mode_update",
          currentModeId: this.#mode,
        });
      case "session/set_model":
        this.#model = String(params.modelId);
        return ok({});
      case "session/set_config_option":
        if (params.configId === "model") this.#model = String(params.value);
        else if (params.configId === "thinking_level") {
          this.#thinking = String(params.value);
        } else return fail(-32602, `no option ${String(params.configId)}`);
        return ok({ configOptions: this.#configOptions() });
      case "session/prompt": {
        this.#running = id;
        const prompt = Array.isArray(params.prompt) ? params.prompt : [];
        const text = prompt.map((b) => (b as Json).text ?? "").join(" ");
        void this.#script(id, String(text));
        return;
      }
      default:
        return fail(-32601, `no method ${method}`);
    }
  }

  /** `session/cancel`: the prompt answers `cancelled`; its open questions are let go. */
  #cancel(): void {
    const id = this.#running;
    if (id === undefined) return;
    this.#running = undefined;
    for (const w of this.#waiting.values()) w.resolve({});
    this.#send({ id, result: { stopReason: "cancelled" } });
  }

  async #script(id: number, prompt: string): Promise<void> {
    const live = () => this.#running === id;
    const lower = prompt.toLowerCase();
    const step = lower.includes("slow") ? 400 : 20;
    const say = async (text: string) => {
      for (const word of text.split(/(?<=\s)/)) {
        if (!live()) return;
        this.update({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: word },
        });
        await this.#sleep(step / 4);
      }
    };
    const end = (stopReason = "end_turn") => {
      if (!live()) return;
      this.#running = undefined;
      this.update({
        sessionUpdate: "usage_update",
        used: 64_000,
        size: 1_000_000,
      });
      this.#send({
        id,
        result: {
          stopReason,
          usage: {
            totalTokens: 64_000,
            inputTokens: 63_820,
            outputTokens: 180,
          },
        },
      });
    };
    const fail = (code: number, message: string) => {
      if (!live()) return;
      this.#running = undefined;
      this.#send({ id, error: { code, message } });
    };
    const plan = (statuses: string[]) =>
      this.update({
        sessionUpdate: "plan",
        entries: [
          "Read notes.md",
          "Change the greeting",
          "Check the diff",
        ].map((content, i) => ({
          content,
          priority: "medium",
          status: statuses[i],
        })),
      });

    await this.#sleep(step);
    if (!live()) return;
    if (this.loggedOut) {
      return fail(ACP_AUTH_REQUIRED, "Authentication required");
    }
    if (lower.includes("fail")) {
      return fail(-32603, "The model returned an error (demo)");
    }
    if (lower.includes("hello") && !lower.includes("slow")) {
      await say("Hello! I am the demo ACP agent.");
      return end();
    }
    if (lower.includes("login")) {
      if (this.#account.failOnce("antigravity")) {
        return fail(ACP_AUTH_REQUIRED, "Authentication required (demo)");
      }
      await say("You are logged in now.");
      return end();
    }
    if (lower.includes("question")) {
      const answer = await this.ask("elicitation/create", {
        sessionId: this.#session,
        mode: "form",
        message: "A couple of details before I change anything",
        requestedSchema: {
          type: "object",
          properties: {
            color: {
              type: "string",
              title: "Colour",
              description: "Which colour should the greeting be?",
              oneOf: [
                { value: "green", title: "Green" },
                { value: "blue", title: "Blue" },
              ],
            },
            note: {
              type: "string",
              title: "Note",
              description: "Anything else?",
            },
          },
          required: ["color"],
        },
      });
      if (!live()) return;
      const content = (answer.content ?? {}) as Json;
      await say(
        answer.action === "accept"
          ? `You picked ${String(content.color)}${
            content.note ? ` (${String(content.note)})` : ""
          }.`
          : `You said ${String(answer.action ?? "nothing")}.`,
      );
      return end();
    }
    if (lower.includes("subagent")) {
      const child = "5e551000-0000-4000-8000-00000000c41d";
      this.update({
        sessionUpdate: "subagent_update",
        sessionId: child,
        title: "Count the lines",
        description: "Counts the lines in notes.md",
        state: { state: "running" },
      });
      const childUpdate = (update: Json) =>
        this.#send({
          method: "session/update",
          params: { sessionId: child, update },
        });
      childUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "I should read the file." },
      });
      await this.#sleep(step);
      if (!live()) return;
      childUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        title: "Read notes.md",
        kind: "read",
        status: "completed",
        locations: [{ path: `${DEMO_CWD}/notes.md` }],
        rawInput: { path: `${DEMO_CWD}/notes.md` },
        content: [{
          type: "content",
          content: { type: "text", text: OLD_NOTES },
        }],
      });
      childUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "notes.md has 2 lines." },
      });
      await this.#sleep(step);
      if (!live()) return;
      this.update({
        sessionUpdate: "subagent_update",
        sessionId: child,
        state: { state: "idle" },
      });
      await say("The sub-agent says notes.md has 2 lines.");
      return end();
    }
    if (lower.includes("limits")) {
      this.update({
        sessionUpdate: "usage_update",
        used: 910_000,
        size: 1_000_000,
      });
      this.update({ sessionUpdate: "future_update", detail: "demo" });
      this.notify("x/future_notification", { demo: true });
      await this.ask("x/future_request", { demo: true });
      if (!live()) return;
      await say("Still here.");
      return end();
    }
    this.update({
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Looking at notes.md" },
    });
    await say("I'll read the notes first.");
    if (!live()) return;
    this.update({
      sessionUpdate: "tool_call",
      toolCallId: `read-${id}`,
      title: "Read notes.md",
      kind: "read",
      status: "in_progress",
      locations: [{ path: `${DEMO_CWD}/notes.md` }],
    });
    await this.#sleep(step);
    if (!live()) return;
    this.update({
      sessionUpdate: "tool_call_update",
      toolCallId: `read-${id}`,
      status: "completed",
      content: [{
        type: "content",
        content: { type: "text", text: OLD_NOTES },
      }],
    });
    plan(["completed", "in_progress", "pending"]);
    if (this.#mode === "plan") {
      await say("In plan mode I change nothing: the plan is above.");
      return end();
    }
    const editId = `edit-${id}`;
    const edit = {
      toolCallId: editId,
      title: "Edit notes.md",
      kind: "edit",
      status: "pending",
      locations: [{ path: `${DEMO_CWD}/notes.md`, line: 1 }],
      content: [{
        type: "diff",
        path: `${DEMO_CWD}/notes.md`,
        oldText: OLD_NOTES,
        newText: NEW_NOTES,
      }],
    };
    this.update({ sessionUpdate: "tool_call", ...edit });
    let accepted = this.#mode === "accept-edits" || this.#mode === "auto";
    if (!accepted) {
      const answer = await this.ask("session/request_permission", {
        sessionId: this.#session,
        toolCall: edit,
        options: PERMISSION_OPTIONS,
      });
      if (!live()) return;
      const outcome = (answer.outcome ?? {}) as Json;
      accepted = outcome.outcome === "selected" &&
        String(outcome.optionId).startsWith("allow");
    }
    this.update({
      sessionUpdate: "tool_call_update",
      toolCallId: editId,
      status: accepted ? "completed" : "failed",
    });
    await this.#sleep(step);
    if (!live()) return;
    const runId = `run-${id}`;
    this.update({
      sessionUpdate: "tool_call",
      toolCallId: runId,
      title: "Run git diff --stat",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "git diff --stat" },
    });
    await this.#sleep(step);
    if (!live()) return;
    this.update({
      sessionUpdate: "tool_call_update",
      toolCallId: runId,
      status: "completed",
      content: [{
        type: "content",
        content: {
          type: "text",
          text: accepted ? " notes.md | 2 +-\n 1 file changed\n" : "",
        },
      }],
    });
    plan(["completed", "completed", "completed"]);
    await say(
      accepted
        ? "## Done\n\nI changed **notes.md** so the greeting reads *goodbye*."
        : "You declined the change, so nothing changed.",
    );
    end();
  }

  /** Stop every scripted step. */
  stop(): void {
    this.#running = undefined;
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }
}

/** A scripted ACP session: the real client over {@linkcode FakeAcpAgent}. */
export class DemoAcpAdapter implements AgentAdapter {
  readonly label = "Antigravity (demo)";
  readonly images = true;
  #client: AcpClient | undefined;
  #agent: FakeAcpAgent | undefined;
  #account: DemoAccount;

  constructor(opts: { account?: DemoAccount } = {}) {
    this.#account = opts.account ?? new DemoAccount();
  }

  async start(
    spec: AgentSessionSpec,
    sink: AgentSink,
    hooks: AgentHooks,
  ): Promise<void> {
    let client: AcpClient | undefined = undefined;
    // The agent answers on a later tick, as a process would.
    const agent = new FakeAcpAgent(
      (line) => queueMicrotask(() => client?.line(line)),
      this.#account,
    );
    client = new AcpClient({
      write: (line) => {
        queueMicrotask(() => agent.receive(line));
        return Promise.resolve();
      },
      sink,
      hooks,
      label: "Antigravity",
    });
    this.#agent = agent;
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

  configure(patch: AgentLivePatch): Promise<boolean> {
    return this.#client?.configure(patch) ?? Promise.resolve(false);
  }

  stop(): void {
    this.#agent?.stop();
    this.#client?.close("stopped");
    this.#client = undefined;
  }

  /** The demo agent's past sessions, through the real client's `session/list`. */
  async listSessions(cwd: string): Promise<PastSession[] | undefined> {
    let client: AcpClient | undefined = undefined;
    const agent = new FakeAcpAgent(
      (line) => queueMicrotask(() => client?.line(line)),
      this.#account,
    );
    client = new AcpClient({
      write: (line) => {
        queueMicrotask(() => agent.receive(line));
        return Promise.resolve();
      },
      sink: { event: () => {} },
      hooks: { approve: () => Promise.resolve("deny") },
      label: "Antigravity",
    });
    try {
      return await client.listSessions(cwd);
    } finally {
      agent.stop();
      client.close("stopped");
    }
  }
}
