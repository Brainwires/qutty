// Install on demand: picking a `+` menu row (Terminal or Coding, the page's menu or the native
// New Tile With) whose tool is not installed comes here (lib/install.ts has the table and the
// plans). The user is asked first (app/install-dialog.tsx); on Install the official command runs
// in a terminal tile on the host, and when it ends the tool is looked for again (the backend's
// `launchables`, which searches the user bin folders by absolute path, so a fresh install is
// found although no shell's PATH knows it yet). Found: what the user picked opens. Not: the
// installer's tile stays open with its output and the dialog says why, with the vendor's docs.
// Each install (start and result) goes to the install log (`<app support>/install-log.jsonl`).

import { useCallback, useRef, useState } from "denext";
import {
  type InstallCommand,
  type InstallHost,
  installPlan,
  installProfile,
  type InstallSpec,
} from "../lib/install.ts";
import { type LaunchEntry, redetected } from "../lib/launcher.ts";
import type { AgentProfile } from "../lib/ssh-ui.ts";
import type { PtyBackend } from "../lib/pty-client.ts";
import type { AgentKind } from "../lib/agent/adapter.ts";
import type { InstallDialogState } from "./install-dialog.tsx";

/** What opens once the tool is installed: the row the user picked. */
export type InstallThen =
  /** Terminal → the tool in a plain terminal (its entry, found again after the install). */
  | { kind: "terminal" }
  /** Coding → an agent tile on `agent` (Claude Code's folder dialog as usual). */
  | { kind: "chat"; agent: AgentKind; presetId?: string }
  /** Coding → "Ollama models…". */
  | { kind: "ollamaModels" };

/** An install asked for: the tool (lib/install.ts `INSTALLS`) and what opens after it. */
export interface InstallRequest {
  tool: string;
  then: InstallThen;
}

export interface UseInstallerOptions {
  backend: PtyBackend | null;
  /** The OS and installers found (the backend's last `launchables`). */
  host(): InstallHost | undefined;
  /** Open a terminal tile running `profile`; returns its id. */
  openTile(profile: AgentProfile): string | null;
  /** Open an install page (a web tile, or the browser). */
  openPage(url: string): void;
  /**
   * The tool is installed: open what was picked. `entry` is the tool's Terminal entry (with its
   * absolute path) for an agent tool.
   */
  installed(request: InstallRequest, entry: LaunchEntry | undefined): void;
  /** The dialog closed: the keyboard back to the focused tile. */
  refocus(): void;
}

/** An install running in a tile. */
interface Running {
  request: InstallRequest;
  spec: InstallSpec;
  method: InstallCommand;
}

const warn = (what: string) => (e: unknown) =>
  console.warn(`install: ${what}:`, e);

export function useInstaller(opts: UseInstallerOptions) {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [dialog, setDialog] = useState<
    { state: InstallDialogState; request?: InstallRequest } | null
  >(null);
  /** The installs running, by tile id. */
  const running = useRef(new Map<string, Running>());

  const log = (tool: string, command: string, result: string) =>
    void optsRef.current.backend?.installLog({ tool, command, result })
      .catch(warn("log"));

  /** Ask before installing `request.tool` (a tool the table does not know: nothing happens). */
  const request = useCallback((req: InstallRequest) => {
    const ask = (host: InstallHost | undefined) => {
      const plan = host && installPlan(req.tool, host);
      if (plan) setDialog({ state: { phase: "ask", plan }, request: req });
    };
    const o = optsRef.current;
    const host = o.host();
    if (host) return ask(host);
    // Not read yet: ask the backend first.
    void o.backend?.launchables().then((f) => ask(f.install), warn("host"));
  }, []);

  const close = useCallback(() => {
    setDialog(null);
    optsRef.current.refocus();
  }, []);

  /** Install: the plan's command in a new tile, logged. */
  const install = useCallback(() => {
    const d = dialog;
    if (!d || d.state.phase !== "ask" || d.state.plan.kind !== "run") return;
    const { spec, method } = d.state.plan;
    const req = d.request!;
    setDialog(null);
    const id = optsRef.current.openTile(installProfile(spec, method));
    if (!id) return;
    running.current.set(id, { request: req, spec, method });
    log(spec.id, method.command, "started");
  }, [dialog]);

  const openPage = useCallback((url: string) => {
    setDialog(null);
    optsRef.current.openPage(url);
  }, []);

  /** The tool, looked for again: its Terminal entry (an agent tool), or whether Ollama is here. */
  const detect = async (
    tool: string,
  ): Promise<{ ok: boolean; entry?: LaunchEntry }> => {
    const backend = optsRef.current.backend;
    if (!backend) return { ok: false };
    if (tool === "ollama") {
      return { ok: (await backend.ollamaStatus()).installed };
    }
    const entry = redetected(await backend.launchables(), tool);
    return entry ? { ok: true, entry } : { ok: false };
  };

  /**
   * Tile `id` exited: when it is an install, log the result, look for the tool again and open
   * what was picked, or say why not. Returns whether it was an install (its tile stays open).
   */
  const exited = useCallback(
    (id: string, exit: { exitCode: number | null; signal?: number | null }) => {
      const run = running.current.get(id);
      if (!run) return false;
      running.current.delete(id);
      const { request: req, spec, method } = run;
      const fail = (result: string, why: string) => {
        log(spec.id, method.command, result);
        setDialog({ state: { phase: "failed", spec, why } });
      };
      if (exit.exitCode !== 0 || exit.signal) {
        const how = exit.signal
          ? `signal ${exit.signal}`
          : `code ${exit.exitCode}`;
        fail(`failed: ${how}`, `The installer exited with ${how}.`);
        return true;
      }
      void detect(req.tool).then(
        ({ ok, entry }) => {
          if (!ok) {
            fail(
              "not found after install",
              `The installer finished, but Qutty can't find ${req.tool}${
                method.installsTo ? ` in ${method.installsTo}` : ""
              }.`,
            );
            return;
          }
          log(spec.id, method.command, "ok");
          optsRef.current.installed(req, entry);
        },
        (e) => {
          warn("detect")(e);
          fail("not found after install", `Qutty can't find ${req.tool}.`);
        },
      );
      return true;
    },
    [],
  );

  return {
    request,
    exited,
    install,
    openPage,
    close,
    dialog: dialog?.state ?? null,
  };
}
