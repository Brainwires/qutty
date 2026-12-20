// Issue Tracker & Multi-Forge PR Launcher (GitHub, GitLab, Bitbucket, Forgejo, Linear, Jira)
// + 1-Click Coding Harness Updater + 1Password `op://` Secret Reference tester.

import { useState } from "denext";
import {
  buildForgeTaskPrompt,
  HARNESS_UPDATE_SPECS,
  isValidOpReference,
  parseForgeReference,
} from "../lib/scm/forges.ts";
import type { AgentToolsClient } from "../lib/agent/tools-client.ts";
import { Modal } from "./modal.tsx";

export function IssueLauncherModal(props: {
  defaultCwd: string;
  agentTools?: AgentToolsClient;
  onLaunchCoding(opts: {
    cwd: string;
    prompt: string;
    title: string;
  }): void;
  onRunTerminal(cwd: string, command: string): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<"forge" | "harnesses" | "secrets">("forge");
  const [refInput, setRefInput] = useState("");
  const [cwd, setCwd] = useState(props.defaultCwd);
  const [ghAccount, setGhAccount] = useState("");
  const [opRef, setOpRef] = useState("");
  const [opStatus, setOpStatus] = useState<string | null>(null);
  const [opBusy, setOpBusy] = useState(false);

  const parsed = parseForgeReference(refInput);

  const launchForge = () => {
    if (!parsed) return;
    const prompt = buildForgeTaskPrompt(parsed, ghAccount);
    props.onLaunchCoding({
      cwd: cwd.trim() || props.defaultCwd || ".",
      prompt,
      title: `${parsed.forge.toUpperCase()} ${parsed.id}`,
    });
    props.onClose();
  };

  const testOpRef = async () => {
    if (!isValidOpReference(opRef) || !props.agentTools?.resolveOpSecret) {
      return;
    }
    setOpBusy(true);
    setOpStatus(null);
    try {
      const res = await props.agentTools.resolveOpSecret(opRef.trim());
      if (res.ok) {
        setOpStatus(
          `Resolved cleanly (${
            res.length ?? 0
          } chars) — ready for API Client / DB Explorer.`,
        );
      } else {
        setOpStatus(res.error ?? "Could not resolve via 1Password CLI.");
      }
    } finally {
      setOpBusy(false);
    }
  };

  return (
    <Modal
      label="Issues, Multi-Forge PRs, Harness Updater & 1Password"
      testid="issue-launcher-modal"
      class="agent-env-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Forge Launcher & Dev Tools</h3>
          <div class="agent-env-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "forge" ? " is-active" : ""
              }`}
              onClick={() => setTab("forge")}
            >
              PR / Issue Launcher
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "harnesses" ? " is-active" : ""
              }`}
              onClick={() => setTab("harnesses")}
            >
              Harness Updater
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "secrets" ? " is-active" : ""
              }`}
              onClick={() => setTab("secrets")}
            >
              1Password (op://)
            </button>
          </div>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        {tab === "forge" && (
          <div class="agent-env-form is-col" data-testid="issue-launcher-forge">
            <div class="agent-dim">
              Paste any GitHub, GitLab, Bitbucket, Forgejo/Gitea PR or Issue
              URL, or a Linear/Jira ticket key (e.g. <code>ENG-142</code>):
            </div>
            <input
              type="text"
              data-testid="forge-ref-input"
              placeholder="https://github.com/org/repo/pull/42 or ENG-142"
              value={refInput}
              onInput={(e) =>
                setRefInput((e.currentTarget as HTMLInputElement).value)}
            />
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Repository folder (cwd)"
                value={cwd}
                onInput={(e) =>
                  setCwd((e.currentTarget as HTMLInputElement).value)}
              />
              <input
                type="text"
                placeholder="Optional GitHub account (per-org gh auth switch)"
                value={ghAccount}
                onInput={(e) =>
                  setGhAccount((e.currentTarget as HTMLInputElement).value)}
              />
            </div>
            {parsed && (
              <div class="agent-env-row" data-testid="forge-ref-preview">
                <span class="agent-env-badge">{parsed.forge}</span>
                <strong>{parsed.kind.toUpperCase()} {parsed.id}</strong>
                {parsed.repo && <code class="agent-dim">{parsed.repo}</code>}
                <span class="agent-changes-spacer" />
                <code class="agent-dim">branch: {parsed.suggestedBranch}</code>
              </div>
            )}
            <div class="agent-env-form">
              <span class="agent-changes-spacer" />
              <button
                type="button"
                class="btn-primary agent-btn"
                data-testid="forge-launch-btn"
                disabled={!parsed}
                onClick={launchForge}
              >
                Launch Coding Tile
              </button>
            </div>
          </div>
        )}

        {tab === "harnesses" && (
          <div class="agent-env-list" data-testid="harness-updater-list">
            <div class="agent-dim">
              1-click CLI updates for your installed coding harnesses (runs each
              harness&apos;s official updater in a terminal tile):
            </div>
            {HARNESS_UPDATE_SPECS.map((h) => (
              <div class="agent-env-row" key={h.id}>
                <strong>{h.label}</strong>
                <code class="agent-dim">
                  {h.program} {h.args.join(" ")}
                </code>
                <span class="agent-changes-spacer" />
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  data-testid={`harness-update-${h.id}`}
                  onClick={() => {
                    props.onRunTerminal(
                      cwd.trim() || props.defaultCwd || ".",
                      `${h.program} ${h.args.join(" ")}`,
                    );
                    props.onClose();
                  }}
                >
                  Update
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === "secrets" && (
          <div class="agent-env-form is-col" data-testid="op-secrets-panel">
            <div class="agent-dim">
              Test resolving a 1Password secret reference (<code>
                op://vault/item/field
              </code>) via your local <code>op</code>{" "}
              CLI without storing plaintext secrets on disk:
            </div>
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="op://Engineering/Staging DB/password"
                value={opRef}
                onInput={(e) =>
                  setOpRef((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-primary agent-btn"
                disabled={!isValidOpReference(opRef) || opBusy ||
                  !props.agentTools?.resolveOpSecret}
                onClick={() =>
                  void testOpRef()}
              >
                {opBusy ? "Resolving…" : "Verify op://"}
              </button>
            </div>
            {opStatus && <div class="agent-dim">{opStatus}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
