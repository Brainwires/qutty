/**
 * The demo backend's installs (lib/install.ts): what it reports for planning one (macOS, with
 * curl, bash, npm, brew...), and a fake installer for the tile an install opens, so the e2e
 * suite runs the whole flow (ask, install, re-detect, launch) without running anything. The fake
 * prints the command and a success line and "installs" the tool: the demo's `launchables` list
 * it from then on, and the demo agent answers to its name. Hermes Agent's fake install fails,
 * for the failure path.
 *
 * @module
 */

import { AGENT_TOOLS, type AgentInfo, type Launchables } from "./launcher.ts";
import { INSTALL_SCRIPT, type InstallHost } from "./install.ts";

/** What the demo says this machine is and has. */
const DEMO_INSTALL_HOST: InstallHost = {
  os: "darwin",
  helpers: ["bash", "brew", "curl", "git", "npm", "sh", "tar"],
};

/** The tool whose fake install fails. */
const DEMO_FAILING_INSTALL = "Hermes Agent";

/** A fake install a tile runs: the command, the tool's label, and the outcome. */
export interface DemoInstallRun {
  command: string;
  label: string;
  ok: boolean;
  /** Mark the tool installed (on success). */
  done(): void;
}

export interface DemoInstalls {
  /** The demo's launchables with the tools installed so far and the install host. */
  launchables(base: Launchables): Launchables;
  /** The fake install `program args` stands for (an install tile's script), if it is one. */
  command(
    program: string | undefined,
    args: readonly string[] | undefined,
  ): DemoInstallRun | undefined;
  /** A tool the demo installed, by its path or name. */
  agentOf(program: string | undefined): AgentInfo | undefined;
}

export function createDemoInstalls(): DemoInstalls {
  const installed: AgentInfo[] = [];
  return {
    launchables(base) {
      const agents = [
        ...base.agents,
        ...installed.filter((a) => !base.agents.some((b) => b.name === a.name)),
      ];
      // In the table's order, as the backend reports them.
      agents.sort((a, b) =>
        AGENT_TOOLS.findIndex((t) => t.name === a.name) -
        AGENT_TOOLS.findIndex((t) => t.name === b.name)
      );
      return {
        ...base,
        agents,
        install: {
          ...DEMO_INSTALL_HOST,
          helpers: [...DEMO_INSTALL_HOST.helpers],
        },
      };
    },
    command(program, args) {
      if (
        program !== "/bin/sh" || args?.[1] !== INSTALL_SCRIPT ||
        args[2] !== "qutty-install"
      ) return undefined;
      const command = args[3] ?? "";
      const label = args[4] ?? "";
      const tool = AGENT_TOOLS.find((t) => t.label === label);
      const ok = label !== DEMO_FAILING_INSTALL;
      return {
        command,
        label,
        ok,
        done() {
          if (!ok || !tool || installed.some((a) => a.name === tool.name)) {
            return;
          }
          installed.push({
            name: tool.name,
            label: tool.label,
            path: `/Users/demo/.local/bin/${tool.name}`,
          });
        },
      };
    },
    agentOf(program) {
      return program === undefined
        ? undefined
        : installed.find((a) => a.path === program || a.name === program);
    },
  };
}
