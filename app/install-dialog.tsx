// "Claude Code isn't installed. Install it now?": what picking a not-installed tool in the `+`
// menu (Terminal or Coding) asks first (app/use-installer.ts). It shows the exact official
// command (lib/install.ts), what it is and where it installs, and Install / Cancel; a tool with
// nothing to run here (an app download, a missing prerequisite) offers its install page instead.
// After a failed install the same dialog says why and links the vendor's install docs; the
// installer's tile stays open with its output. Escape or a click on the backdrop cancels; focus
// starts on the default button and Tab stays inside (app/modal.tsx).

import { useEffect, useRef } from "denext";
import { Modal } from "./modal.tsx";
import type { InstallPlan, InstallSpec } from "../lib/install.ts";

/** What the dialog shows. */
export type InstallDialogState =
  /** Asking before an install (or before opening the install page). */
  | { phase: "ask"; plan: InstallPlan }
  /** The install failed: why, and the vendor's docs. */
  | { phase: "failed"; spec: InstallSpec; why: string };

export interface InstallDialogProps {
  state: InstallDialogState;
  /** Install (a `run` plan). */
  onInstall(): void;
  /** Open `url` (the install page). */
  onOpenPage(url: string): void;
  onClose(): void;
}

export function InstallDialog(props: InstallDialogProps) {
  const defaultRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => defaultRef.current?.focus(), [props.state]);
  const s = props.state;
  const spec = s.phase === "ask" ? s.plan.spec : s.spec;
  const title = s.phase === "failed"
    ? `${spec.label} didn't install`
    : `${spec.label} isn't installed`;
  return (
    <Modal
      label={title}
      testid="install-dialog"
      class="install-dialog"
      onClose={props.onClose}
    >
      <div class="modal-head">
        <h2 data-testid="install-title">{title}</h2>
      </div>
      <div class="install-text">
        {s.phase === "failed"
          ? (
            <p data-testid="install-why">
              {s.why} The installer's output stays in its terminal tile.
            </p>
          )
          : s.plan.kind === "run"
          ? <RunPlan plan={s.plan} onOpenPage={props.onOpenPage} />
          : <p data-testid="install-why">{s.plan.reason}</p>}
      </div>
      <div class="install-actions">
        {s.phase === "failed"
          ? (
            <>
              <span class="install-gap" />
              <button
                type="button"
                class="btn-quiet"
                data-testid="install-cancel"
                onClick={props.onClose}
              >
                Close
              </button>
              <button
                type="button"
                class="btn-primary"
                data-testid="install-docs"
                ref={defaultRef}
                onClick={() => props.onOpenPage(spec.docs)}
              >
                Open Install Docs
              </button>
            </>
          )
          : (
            <>
              <span class="install-gap" />
              <button
                type="button"
                class="btn-quiet"
                data-testid="install-cancel"
                onClick={props.onClose}
              >
                Cancel
              </button>
              {s.plan.kind === "run"
                ? (
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="install-confirm"
                    ref={defaultRef}
                    onClick={props.onInstall}
                  >
                    Install
                  </button>
                )
                : (
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="install-docs"
                    ref={defaultRef}
                    onClick={() => props.onOpenPage(s.plan.spec.docs)}
                  >
                    Open Install Page
                  </button>
                )}
            </>
          )}
      </div>
    </Modal>
  );
}

/** A `run` plan: the question, the command, where it goes, what was skipped and why. */
function RunPlan(props: {
  plan: Extract<InstallPlan, { kind: "run" }>;
  onOpenPage(url: string): void;
}) {
  const { spec, method, skipped } = props.plan;
  return (
    <>
      <p>
        Install it now? Qutty runs {method.by}{" "}
        in a new terminal tile, then opens {spec.label}.
      </p>
      <pre class="install-command" data-testid="install-command">
        {method.command}
      </pre>
      {method.installsTo && (
        <p data-testid="install-where">
          Installs to <code>{method.installsTo}</code>.
        </p>
      )}
      {method.sudo && <p>It asks for your administrator password (sudo).</p>}
      {skipped.map((s) => (
        <p class="field-hint" key={s.method.command}>
          {s.method.by} needs {s.missing.join(" and ")}, which{" "}
          {s.missing.length === 1 ? "isn't" : "aren't"} installed.
        </p>
      ))}
      <p class="field-hint">
        From{" "}
        <a
          href={method.source}
          data-testid="install-source"
          onClick={(e) => {
            e.preventDefault();
            props.onOpenPage(method.source);
          }}
        >
          {spec.label}'s install docs
        </a>
        .
      </p>
    </>
  );
}
