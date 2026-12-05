// Resume lines on Windows, for real (Windows only; the strings themselves are pinned on every OS in
// tests/agent_resume_test.ts): the line Qutty types into a fresh cmd.exe, Windows PowerShell or
// PowerShell 7 to resume an agent (lib/agent/resume.ts) is typed into a real ConPTY shell, and a
// fake agent, npm-style (`codex.cmd` / `claude.cmd`: a batch file in front of the program), writes
// down the folder it started in and the arguments it got. They must be the project folder (with a
// space, `&`, parentheses and a `'` in its name) and exactly the hub's arguments and the resume
// arguments, including Codex's TOML overrides, which hold `<`, `>` and `'`.
//
// Run: deno task test

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { resolveProgram } from "../desktop/pty.ts";
import { resumeArgs, resumeLine } from "../lib/agent/resume.ts";
import { hubArgsFor, hubPaths } from "../lib/hub/launch.ts";
import { withEnv, withHost } from "./pty_helpers.ts";
import { windowsOnly } from "./os_helpers.ts";

const opts = {
  ignore: windowsOnly,
  sanitizeOps: false,
  sanitizeResources: false,
};

const CMD = Deno.env.get("ComSpec") ?? "C:\\Windows\\System32\\cmd.exe";
const SLOW = 60_000;
const SID = "019a0b2c-3d4e-7f80-9a1b-2c3d4e5f6a7b";

/** The fake agent's program: writes `{ cwd, args }` as JSON to `QUTTY_ARGV_OUT`. */
const ARGV_SCRIPT = `
const out = Deno.env.get("QUTTY_ARGV_OUT");
if (out) Deno.writeTextFileSync(out, JSON.stringify({ cwd: Deno.cwd(), args: Deno.args }));
`;

/** A folder with npm-style `codex.cmd` and `claude.cmd` that run the argv script with `%*`. */
function fakeAgents(root: string): string {
  const bin = join(root, "bin");
  Deno.mkdirSync(bin, { recursive: true });
  const script = join(root, "argv.ts");
  Deno.writeTextFileSync(script, ARGV_SCRIPT);
  for (const name of ["codex", "claude"]) {
    Deno.writeTextFileSync(
      join(bin, `${name}.cmd`),
      `@echo off\r\n"${Deno.execPath()}" run --no-config -A "${script}" %*\r\n`,
    );
  }
  return bin;
}

async function waitForFile(path: string, ms: number): Promise<string> {
  const until = Date.now() + ms;
  for (;;) {
    try {
      const text = Deno.readTextFileSync(path);
      if (text.endsWith("}")) return text;
    } catch { /* not yet */ }
    if (Date.now() > until) throw new Error(`no ${path} after ${ms} ms`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * A folder as one spelling: its real path without `\\?\`, in lower case (cmd.exe keeps an 8.3
 * name such as `RUNNER~1` from the temp folder, PowerShell gives the long one).
 */
function samePath(p: string): string {
  return Deno.realPathSync(p).replace(/^\\\\\?\\/, "").toLowerCase();
}

/** The shells to try: cmd.exe and Windows PowerShell always, PowerShell 7 when it is there. */
async function shells(): Promise<
  { shell: string; flavor: "cmd" | "powershell" }[]
> {
  const out: { shell: string; flavor: "cmd" | "powershell" }[] = [
    { shell: CMD, flavor: "cmd" },
  ];
  for (const name of ["powershell", "pwsh"]) {
    const shell = await resolveProgram(name);
    if (shell) out.push({ shell, flavor: "powershell" });
  }
  return out;
}

Deno.test(
  "resume lines (Windows): typed into cmd.exe and PowerShell, the agent starts in its folder with its arguments",
  opts,
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-resume-" });
    try {
      const bin = fakeAgents(root);
      const project = join(root, "my app & co (1)'s");
      Deno.mkdirSync(project);
      // A home with a space in it: the hub's paths (`C:\Users\Jane Doe\.qutty\…`) as arguments.
      const paths = hubPaths("C:\\Users\\Jane Doe");
      const cases = [
        { harness: "codex" as const },
        { harness: "claude" as const },
      ];
      for (const { shell, flavor } of await shells()) {
        for (const { harness } of cases) {
          const out = join(root, `${harness}-${flavor}-${Date.now()}.json`);
          const hub = hubArgsFor(harness, paths);
          const line = resumeLine(
            { harness, session: SID, cwd: project },
            hub,
            undefined,
            flavor,
          );
          assert(line !== undefined, `${harness} in ${flavor}: a line`);
          await withEnv({
            PATH: `${bin};${Deno.env.get("PATH") ?? ""}`,
            QUTTY_ARGV_OUT: out,
          }, async () => {
            await withHost(async (host, rec) => {
              const t = await host.spawn({
                cols: 200,
                rows: 50,
                cwd: root,
                shell,
              });
              await rec.waitReady(t.id, SLOW);
              await host.write(t.id, line);
              let got: { cwd: string; args: string[] };
              try {
                got = JSON.parse(await waitForFile(out, SLOW));
              } catch (e) {
                throw new Error(
                  `${harness} in ${shell}: ${e}\nline: ${line}\nscreen:\n${
                    rec.text(t.id).slice(-2000)
                  }`,
                );
              }
              assertEquals(
                samePath(got.cwd),
                samePath(project),
                `${harness} in ${shell}: the folder`,
              );
              assertEquals(
                got.args,
                [...hub, ...resumeArgs(harness, SID)],
                `${harness} in ${shell}: the arguments\nline: ${line}`,
              );
              await host.write(t.id, "exit\r");
            });
          });
        }
      }
    } finally {
      await Deno.remove(root, { recursive: true }).catch(() => {});
    }
  },
);

Deno.test(
  "resume lines (Windows): an agent tile's own program (the .cmd by its path) in cmd.exe and PowerShell, then the shell ends",
  opts,
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-resume-tile-" });
    try {
      const bin = fakeAgents(root);
      const project = join(root, "proj two");
      Deno.mkdirSync(project);
      for (const { shell, flavor } of await shells()) {
        const out = join(root, `tile-${flavor}-${Date.now()}.json`);
        const line = resumeLine(
          { harness: "claude", session: SID, cwd: project },
          [],
          { path: join(bin, "claude.cmd"), args: ["--model", "opus"] },
          flavor,
        );
        assert(line !== undefined);
        await withEnv({ QUTTY_ARGV_OUT: out }, async () => {
          await withHost(async (host, rec) => {
            const t = await host.spawn({
              cols: 200,
              rows: 50,
              cwd: root,
              shell,
            });
            await rec.waitReady(t.id, SLOW);
            await host.write(t.id, line);
            const got = JSON.parse(await waitForFile(out, SLOW));
            assertEquals(samePath(got.cwd), samePath(project));
            assertEquals(got.args, ["--model", "opus", "--resume", SID]);
            // The tile was the agent: its shell ends with it.
            await rec.waitExit(t.id, SLOW);
          });
        });
      }
    } finally {
      await Deno.remove(root, { recursive: true }).catch(() => {});
    }
  },
);
