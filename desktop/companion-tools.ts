// The companion's newer hub tools, wired to the desktop hub (desktop/hub.ts builds them): the
// Coding tile tools over the hub's agent sessions (lib/hub/agent-tools.ts), the background web
// tools over Deno's fetch (lib/hub/fetch-tools.ts), and the page method that hands the hub
// Settings → Companion → Tools (lib/companion/tool-policy.ts), which the hub's handler enforces.
//
// `answer_permission` in "Ask me first" asks the user with the hub's own `ask_user` question from
// the companion: it shows in the companion's bubble (or the ask card when the companion is off),
// and the button picked decides.

import type { HubCore } from "../lib/hub/core.ts";
import type { AgentSessions } from "../lib/agent/sessions.ts";
import type { AgentToolHost } from "../lib/hub/agent-tools.ts";
import { denoFetchHost, type FetchToolHost } from "../lib/hub/fetch-tools.ts";
import {
  type CompanionToolSettings,
  sanitizeToolSettings,
} from "../lib/companion/tool-policy.ts";
import { objectSchema } from "./schema.ts";

/** What the companion's tools need of the desktop hub. */
export interface CompanionToolDeps {
  core: HubCore;
  agents: () => AgentSessions;
  /** Settings → Companion → Tools, as the page last sent them. */
  settings: () => CompanionToolSettings;
  /** The companion's name (Settings → Companion → Name), for the permission bubble. */
  name: () => string;
}

/** The Coding tile tools' host over the hub's agent sessions. */
export function agentToolHost(deps: CompanionToolDeps): AgentToolHost {
  return {
    tile: (target) => deps.core.tile(target),
    snapshot: (id) => deps.agents().snapshot(id),
    send: (id, message) => deps.agents().send(id, message),
    interrupt: (id) => deps.agents().interrupt(id),
    answer: (id, requestId, decision) =>
      deps.agents().answer(id, requestId, decision),
    restart: (id, patch) => deps.agents().restart(id, patch),
    ask: (text, actions, signal) =>
      deps.core.ask({ role: "companion" }, text, actions, {
        wait: true,
        ...(signal ? { signal } : {}),
      }).answer ?? Promise.resolve(null),
    companionName: () => deps.name(),
    permissionMode: () => deps.settings().permissionMode,
    onSessionUpdate: (fn) => deps.agents().onUpdate(fn),
  };
}

/** The background web tools' host: the real network, robots.txt as Settings says. */
export function fetchToolHost(deps: CompanionToolDeps): FetchToolHost {
  return denoFetchHost(() => deps.settings().crawlRobots);
}

/** The page's Settings → Companion → Tools (checked again here: the page is not trusted). */
export const companionToolsInput = objectSchema<CompanionToolSettings>((v) =>
  sanitizeToolSettings(v)
);
