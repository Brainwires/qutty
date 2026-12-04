// The workspace's half of the `+` picker (app/launch-menu.tsx): what is installed (the backend's
// `launchables`, read at start-up and again whenever the menu opens), the saved SSH hosts, the
// menu's sections, what plain `+` opens, and starting an entry. The rules live in
// lib/launcher.ts.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import {
  flatEntries,
  type Launchables,
  type LaunchEntry,
  type LaunchHost,
  launchSections,
  plusEntry,
  type PlusOpens,
} from "../lib/launcher.ts";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type { TerminalProfile } from "../lib/ssh-ui.ts";
import type { ConnectRequest } from "./connections-dialog.tsx";
import type { OllamaStatus } from "../lib/ollama/cli.ts";
import { ollamaProfile } from "../lib/ollama/harnesses.ts";
import {
  type OllamaPair,
  type OllamaSettings,
  pairOfEntryId,
} from "../lib/ollama/settings.ts";

export interface UseLauncherOptions {
  manager: TerminalManager | null;
  plusOpens: PlusOpens;
  lastLaunch: string | null;
  /** Open a tile running `profile` (the default login shell when omitted). */
  openTile(profile?: TerminalProfile): string | null;
  /** Open an SSH tile, as the Connections dialog does. */
  connect(request: ConnectRequest): void;
  /** Remember `entryId` as the last pick. */
  remember(entryId: string): void;
  /**
   * The picker's "Run in sandbox" starting value (the "new tiles open in the sandbox" setting);
   * `null` while the sandbox is off (no toggle).
   */
  sandboxDefault?: boolean | null;
  /** The Ollama helper's status and settings (its pairs join the menu once Ollama is found). */
  ollama?: { status: OllamaStatus; settings: OllamaSettings };
  /** A not-installed tool was picked (lib/launcher.ts `missing`): offer to install it. */
  install?(entry: LaunchEntry): void;
}

const NONE: Launchables = { shells: [], agents: [] };

/** The pairs the menu offers: recent ones, the default pair, and the one plain `+` opens. */
function candidatePairs(
  settings: OllamaSettings,
  plusOpens: PlusOpens,
): OllamaPair[] {
  const plus = pairOfEntryId(plusOpens);
  return [
    ...(plus ? [plus] : []),
    ...settings.recents,
    ...(settings.harness && settings.model
      ? [{ harness: settings.harness, model: settings.model }]
      : []),
  ];
}

export function useLauncher(opts: UseLauncherOptions) {
  const { manager } = opts;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [found, setFound] = useState<Launchables>(NONE);
  const [hosts, setHosts] = useState<LaunchHost[]>([]);
  const sandboxDefault = opts.sandboxDefault ?? null;
  const [inSandbox, setInSandbox] = useState(sandboxDefault === true);
  const inSandboxRef = useRef(inSandbox);
  inSandboxRef.current = inSandbox;
  // Each opening of the menu starts from the default.
  const sandboxDefaultRef = useRef(sandboxDefault);
  sandboxDefaultRef.current = sandboxDefault;

  /** Read what is installed and the saved hosts again (each failure leaves the old list). */
  const refresh = useCallback(() => {
    setInSandbox(sandboxDefaultRef.current === true);
    const backend = optsRef.current.manager?.backend;
    if (!backend) return;
    void backend.launchables().then(setFound, () => {});
    void backend.sshHosts().then(
      (r) =>
        setHosts(r.hosts.map((h) => ({
          alias: h.alias,
          ...(h.tint ? { tint: h.tint } : {}),
        }))),
      () => {},
    );
  }, []);

  useEffect(() => {
    if (manager) refresh();
  }, [manager, refresh]);

  const ollama = opts.ollama;
  const ollamaKey = ollama
    ? JSON.stringify([
      ollama.status.installed,
      ollama.status.harnesses,
      ollama.status.models.map((m) => m.name),
      ollama.settings,
      opts.plusOpens,
    ])
    : "";
  const sections = useMemo(
    () =>
      launchSections(
        found,
        hosts,
        ollama?.status.installed
          ? {
            pairs: candidatePairs(ollama.settings, opts.plusOpens),
            harnesses: new Set(
              ollama.status.harnesses.filter((h) => h.installed).map((h) =>
                h.name
              ),
            ),
            models: new Set(ollama.status.models.map((m) => m.name)),
          }
          : undefined,
      ),
    // `ollamaKey` stands for the Ollama inputs.
    [found, hosts, ollamaKey],
  );
  const plus = plusEntry(
    opts.plusOpens,
    opts.lastLaunch,
    flatEntries(sections),
  );

  /** Start `entry` in a new tile; a pick from the menu is remembered as the last one. */
  const launch = useCallback((
    entry: LaunchEntry,
    remember = true,
    sandbox?: boolean,
  ) => {
    const o = optsRef.current;
    if (entry.kind === "agent" && entry.missing) {
      o.install?.(entry);
      return;
    }
    const where = sandbox === undefined ? {} : { sandbox };
    switch (entry.kind) {
      case "shell":
        o.openTile(
          entry.shell.isDefault
            ? { kind: "shell", ...where }
            : { kind: "shell", shell: entry.shell.path, ...where },
        );
        break;
      case "agent":
        o.openTile({
          kind: "agent",
          program: entry.agent.path,
          name: entry.agent.name,
          label: entry.agent.label,
          ...where,
        });
        break;
      case "ssh":
        o.connect({
          target: { alias: entry.host.alias },
          label: entry.host.alias,
          ...(entry.host.tint ? { tint: entry.host.tint } : {}),
        });
        break;
      case "ollama":
        // Always on the host: the sandbox has no Ollama server.
        o.openTile({
          ...ollamaProfile(
            o.ollama?.status.path ?? "ollama",
            entry.pair,
          ),
          sandbox: false,
        });
        break;
    }
    if (remember) o.remember(entry.id);
  }, []);

  const plusRef = useRef(plus);
  plusRef.current = plus;
  /** Plain `+` (and ⌘T): what Settings says, else the default shell. */
  const openPlus = useCallback(() => {
    const entry = plusRef.current;
    if (entry) launch(entry, false);
    else optsRef.current.openTile();
  }, [launch]);

  /** A pick from the menu: remembered, and run where its "Run in sandbox" toggle says. */
  const launchFromMenu = useCallback((entry: LaunchEntry) => {
    launch(
      entry,
      true,
      sandboxDefaultRef.current === null ? undefined : inSandboxRef.current,
    );
  }, [launch]);

  // A tool asked for by name (the Dock menu's Terminal → Claude Code) before the entries are in
  // (a window the Dock menu just opened): started once they arrive, dropped if it is not there.
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;
  const pendingAgent = useRef<string | null>(null);
  const agentEntry = (name: string) =>
    flatEntries(sectionsRef.current).find((e) =>
      e.kind === "agent" && e.agent.name === name
    );
  const launchAgentEntry = useCallback((entry: LaunchEntry) => {
    const s = sandboxDefaultRef.current;
    launch(entry, true, s === null ? undefined : s);
  }, [launch]);
  /** Start agent tool `name` in a new terminal, as the `+` menu's Terminal submenu does. */
  const launchAgent = useCallback((name: string) => {
    const entry = agentEntry(name);
    if (entry) return launchAgentEntry(entry);
    pendingAgent.current = name;
    refresh();
  }, [launchAgentEntry, refresh]);
  useEffect(() => {
    const name = pendingAgent.current;
    if (name === null || found === NONE) return;
    pendingAgent.current = null;
    const entry = agentEntry(name);
    if (entry) launchAgentEntry(entry);
  }, [found]);

  const sandboxChoice = sandboxDefault === null ? undefined : {
    on: inSandbox,
    onToggle: () => setInSandbox((v) => !v),
  };

  return {
    sections,
    /** The backend's last answer (the OS and installers, for an install). */
    found,
    plus,
    refresh,
    launch,
    launchFromMenu,
    launchAgent,
    sandboxChoice,
    openPlus,
  };
}
