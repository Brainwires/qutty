// The companion thinks while Coding agents work (Settings → Companion → Reactions), the page side
// of lib/companion/agents-busy.ts, which holds the rules: it hears the hub's tiles (its snapshot,
// then every `tiles` event; app-wide, so the companion in the window, its dock and the floating
// window agree) and counts the busy Coding tiles. When the last one stops, one timer holds the
// face for AGENTS_SETTLE_MS (a brief idle between two steps of a turn does not blink it); a Coding
// agent getting busy again meanwhile cancels it.

import { useEffect, useRef, useState } from "denext";
import type { PtyBackend } from "../../lib/pty-client.ts";
import type { HubSnapshot } from "../../lib/hub/protocol.ts";
import {
  AGENTS_IDLE,
  AGENTS_SETTLE_MS,
  type AgentsFace,
  agentsStep,
  codingBusyCount,
} from "../../lib/companion/agents-busy.ts";

/** Whether the `agents` face is on, and how many Coding agents are busy. */
export function useCompanionAgents(
  backend: Pick<PtyBackend, "onHubTiles" | "hubSnapshot">,
  enabled: boolean,
): AgentsFace {
  const [face, setFace] = useState<AgentsFace>(AGENTS_IDLE);
  const faceRef = useRef<AgentsFace>(AGENTS_IDLE);

  useEffect(() => {
    let live = true;
    let heard = false;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const apply = (next: AgentsFace) => {
      const was = faceRef.current;
      if (was.busy === next.busy && was.on === next.on) return;
      faceRef.current = next;
      setFace(next);
    };
    const onBusy = (busy: number) => {
      const step = agentsStep(faceRef.current, busy, enabled);
      clearTimeout(settle);
      settle = undefined;
      apply(step.face);
      if (step.settle) {
        settle = setTimeout(() => {
          settle = undefined;
          if (live) apply(AGENTS_IDLE);
        }, AGENTS_SETTLE_MS);
      }
    };
    if (!enabled) {
      apply(AGENTS_IDLE);
      return;
    }
    const off = backend.onHubTiles((snapshot: HubSnapshot) => {
      heard = true;
      onBusy(codingBusyCount(snapshot.tiles));
    });
    // The snapshot only fills in what no event has told us yet (an event is newer).
    backend.hubSnapshot().then(
      (snapshot) => {
        if (live && !heard) onBusy(codingBusyCount(snapshot.tiles));
      },
      () => {},
    );
    return () => {
      live = false;
      clearTimeout(settle);
      off();
    };
  }, [backend, enabled]);

  return face;
}
