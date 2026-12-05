// Asks the installed Codex whether it trusts Qutty's hooks (lib/hub/codex-trust.ts has the
// request, the parsing and the verdict): `codex app-server`, the request lines on its stdin (held
// open, the server exits at EOF before it answers), `hooks/list` read back from its output. No
// model, no network, no login: a read of the config. It runs in a hidden PTY (the app
// starts programs through the PTY path: the pattern of desktop/shell-agent.ts), with CODEX_HOME and HOME set to
// the folders the integration edits, and is killed as soon as the answer is in (or after a few
// seconds). On Windows (no bash, and ConPTY rewrites what passes through it) Codex runs as a plain
// child process with pipes instead (`listCodexHooksPiped`).

import { PtyHost } from "./pty.ts";
import type { PtyDataEvent } from "./pty.ts";
import {
  codexHooksListRequest,
  type ListedCodexHook,
  parseHooksListAnswer,
} from "../lib/hub/codex-trust.ts";

/** How long Codex may take to answer. */
const LIST_TIMEOUT_MS = 10_000;

/** The hidden PTY's argv: the request on a held-open stdin, Codex's stderr dropped. */
export function codexHooksListArgv(
  codex: string,
  codexHome: string,
  home: string,
): { program: string; args: string[] } {
  return {
    program: "/bin/bash",
    args: [
      "-c",
      'unset QUTTY_SOCK QUTTY_TILE_ID QUTTY_HUB QUTTY_TILE_TOKEN; { printf "%s" "$1"; sleep 30; } | CODEX_HOME="$2" HOME="$3" "$0" app-server 2>/dev/null',
      codex,
      codexHooksListRequest(home),
      codexHome,
      home,
    ],
  };
}

/** `hooks/list` from the Codex at `codex` (`undefined`: no answer in time, or it failed). */
export async function listCodexHooks(
  opts: {
    codex: string;
    /** `~/.codex` (the folder holding config.toml). */
    codexHome: string;
    home: string;
    timeoutMs?: number;
  },
): Promise<ListedCodexHook[] | undefined> {
  if (Deno.build.os === "windows") return await listCodexHooksPiped(opts);
  let output = "";
  let settle: (hooks: ListedCodexHook[] | undefined) => void = () => {};
  const answered = new Promise<ListedCodexHook[] | undefined>((r) =>
    settle = r
  );
  const host = new PtyHost((event, data) => {
    if (event === "data") {
      output += (data as PtyDataEvent).data;
      const hooks = parseHooksListAnswer(output);
      if (hooks) settle(hooks);
    } else {
      settle(parseHooksListAnswer(output));
    }
  });
  const { program, args } = codexHooksListArgv(
    opts.codex,
    opts.codexHome,
    opts.home,
  );
  const { id } = await host.spawn(
    { cols: 400, rows: 50, program, args, cwd: opts.home },
    { owner: "codex-trust" },
  );
  const timer = setTimeout(
    () => settle(undefined),
    opts.timeoutMs ?? LIST_TIMEOUT_MS,
  );
  try {
    return await answered;
  } finally {
    clearTimeout(timer);
    host.kill(id);
  }
}

/**
 * The same on Windows, where there is no `/bin/bash` and ConPTY rewrites what passes through it:
 * `codex app-server` as a plain child process with pipes (desktop/run-command.ts's reason), the
 * request written to its stdin, which stays open until the answer is in. The tile variables are
 * left out of its environment, as on macOS and Linux.
 */
async function listCodexHooksPiped(
  opts: { codex: string; codexHome: string; home: string; timeoutMs?: number },
): Promise<ListedCodexHook[] | undefined> {
  const env = Object.fromEntries(
    Object.entries(Deno.env.toObject()).filter(([k]) =>
      !/^QUTTY_(SOCK|TILE_ID|HUB|TILE_TOKEN)$/i.test(k)
    ),
  );
  let child: Deno.ChildProcess;
  try {
    child = new Deno.Command(opts.codex, {
      args: ["app-server"],
      cwd: opts.home,
      env: { ...env, CODEX_HOME: opts.codexHome, HOME: opts.home },
      clearEnv: true,
      stdin: "piped",
      stdout: "piped",
      stderr: "null",
    }).spawn();
  } catch {
    return undefined;
  }
  const writer = child.stdin.getWriter();
  void writer.write(
    new TextEncoder().encode(codexHooksListRequest(opts.home)),
  ).catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((r) => {
    timer = setTimeout(() => r(undefined), opts.timeoutMs ?? LIST_TIMEOUT_MS);
  });
  const read = (async () => {
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      output += decoder.decode(chunk, { stream: true });
      const hooks = parseHooksListAnswer(output);
      if (hooks) return hooks;
    }
    return parseHooksListAnswer(output);
  })().catch(() => undefined);
  try {
    return await Promise.race([read, timeout]);
  } finally {
    clearTimeout(timer);
    try {
      child.kill();
    } catch { /* exited */ }
    await writer.close().catch(() => {});
    await child.stdout.cancel().catch(() => {});
    await child.status.catch(() => {});
  }
}
