// Start Hub: shown when a workspace window has no open tabs (both as the default startup
// screen and whenever the last tab is closed). Gives one-click access to every tile type,
// grouped Connection Managers (SSH, VNC, Remote Desktop, RTCI Access), DevOps workbenches,
// saved layouts, named sessions, and Startup preferences.

import { useState } from "denext";
import { type KeyPlatform, shortcutLabel } from "../lib/workspace/keys.ts";
import {
  COURSE_STARTER_PACKS,
  coursePackToJson,
  type CourseStarterPack,
} from "../lib/workspace/course-packs.ts";

export interface StartHubProps {
  platform: KeyPlatform;
  /** Whether Web Browser tiles can open external pages (desktop native webview or iframe). */
  canWeb: boolean;
  /** Saved + built-in layouts offered for one-click launch from the footer. */
  layouts: readonly { id: string; name: string }[];
  onNewTerminal(): void;
  onNewCoding(): void;
  onNewWeb(): void;
  onNewEditor(): void;
  onNewScm(): void;
  onOpenSsh(): void;
  onOpenVnc(): void;
  onOpenRdp(): void;
  onOpenRtci(): void;
  onNewFleet(): void;
  onNewDenext(): void;
  onNewTests(): void;
  onNewApi(): void;
  onNewDb(): void;
  onNewContainers(): void;
  onNewJupyter(): void;
  onNewPlayground(): void;
  onNewDebug(): void;
  onLaunchCoursePack?(pack: CourseStarterPack): void;
  onOpenLayout(id: string): void;
  onOpenSessions(): void;
  onOpenStartupSettings(): void;
  onOpenFirstRun?(): void;
}

export function StartHub(props: StartHubProps) {
  const { platform } = props;
  const quickLayouts = props.layouts.slice(0, 4);
  const [copiedPackId, setCopiedPackId] = useState<string | null>(null);

  const copyPackTemplate = (pack: CourseStarterPack) => {
    const json = coursePackToJson(pack);
    void globalThis.navigator?.clipboard?.writeText(json).then(() => {
      setCopiedPackId(pack.id);
      setTimeout(() => setCopiedPackId(null), 1800);
    }, () => {});
  };

  return (
    <div class="empty start-hub" data-testid="empty">
      <div class="start-hub-inner" data-testid="start-hub">
        <div class="start-hub-head">
          <h2 class="start-hub-title">Start something new</h2>
          <p class="start-hub-sub">
            Open a tab, launch a connection manager, or jump into a saved
            layout.
          </p>
        </div>

        <section class="start-hub-section" aria-label="Workspace">
          <div class="start-hub-label">Workspace</div>
          <div class="start-hub-grid">
            <button
              type="button"
              class="start-hub-card is-primary"
              data-testid="empty-new"
              onClick={props.onNewTerminal}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">Terminal</span>
                <kbd>{shortcutLabel("Mod+T", platform)}</kbd>
              </span>
              <span class="start-hub-card-desc">Local login shell</span>
            </button>

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-coding"
              onClick={props.onNewCoding}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">Coding Agent</span>
              </span>
              <span class="start-hub-card-desc">
                Claude, Codex, Antigravity, Gemini…
              </span>
            </button>

            {props.canWeb && (
              <button
                type="button"
                class="start-hub-card"
                data-testid="empty-new-web"
                onClick={props.onNewWeb}
              >
                <span class="start-hub-card-head">
                  <span class="start-hub-card-name">Web Browser</span>
                </span>
                <span class="start-hub-card-desc">
                  Native browser tab &amp; DevTools
                </span>
              </button>
            )}

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-editor"
              onClick={props.onNewEditor}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">Document</span>
              </span>
              <span class="start-hub-card-desc">
                Code, Markdown, WYSIWYG &amp; Hex
              </span>
            </button>

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-scm"
              onClick={props.onNewScm}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">Source Control</span>
              </span>
              <span class="start-hub-card-desc">
                Git diff, staging &amp; PR review
              </span>
            </button>
          </div>
        </section>

        <section class="start-hub-section" aria-label="Connection Managers">
          <div class="start-hub-label">Connection Managers</div>
          <div class="start-hub-grid is-connections">
            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-ssh"
              onClick={props.onOpenSsh}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">SSH</span>
                <kbd>{shortcutLabel("Mod+Shift+O", platform)}</kbd>
              </span>
              <span class="start-hub-card-desc">
                Hosts, keys, SFTP &amp; port forwards
              </span>
            </button>

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-vnc"
              onClick={props.onOpenVnc}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">VNC</span>
              </span>
              <span class="start-hub-card-desc">
                Any RFB / VNC remote screen
              </span>
            </button>

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-rdp"
              onClick={props.onOpenRdp}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">Remote Desktop</span>
              </span>
              <span class="start-hub-card-desc">
                Windows RDP connection manager
              </span>
            </button>

            <button
              type="button"
              class="start-hub-card"
              data-testid="empty-new-rtci"
              onClick={props.onOpenRtci}
            >
              <span class="start-hub-card-head">
                <span class="start-hub-card-name">RTCI Access</span>
              </span>
              <span class="start-hub-card-desc">
                Built-in WebRTC remote desktop
              </span>
            </button>
          </div>
        </section>

        <section class="start-hub-section" aria-label="Workbenches and DevOps">
          <div class="start-hub-label">Workbenches &amp; DevOps</div>
          <div class="start-hub-pills">
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-fleet"
              onClick={props.onNewFleet}
            >
              Fleet CI
            </button>
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-denext"
              onClick={props.onNewDenext}
            >
              Denext IDE
            </button>
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-tests"
              onClick={props.onNewTests}
            >
              Test Runner
            </button>
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-api"
              onClick={props.onNewApi}
            >
              API Client
            </button>
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-db"
              onClick={props.onNewDb}
            >
              Database Explorer
            </button>
            <button
              type="button"
              class="start-hub-pill"
              data-testid="empty-new-containers"
              onClick={props.onNewContainers}
            >
              Containers &amp; Ports
            </button>
            <button
              type="button"
              class="start-hub-pill is-jupyter"
              data-testid="empty-new-jupyter"
              onClick={props.onNewJupyter}
            >
              Jupyter Notebook / Lab
            </button>
            <button
              type="button"
              class="start-hub-pill is-playground"
              data-testid="empty-new-playground"
              onClick={props.onNewPlayground}
            >
              Web Playground
            </button>
            <button
              type="button"
              class="start-hub-pill is-debug"
              data-testid="empty-new-debug"
              onClick={props.onNewDebug}
            >
              Debugger (DAP)
            </button>
          </div>
        </section>

        {props.onLaunchCoursePack && (
          <section
            class="start-hub-section"
            aria-label="Course and Lab Starter Packs"
          >
            <div class="start-hub-label">
              Course &amp; Lab Starter Packs (Local-First · Zero Account)
            </div>
            <div class="start-hub-packs" data-testid="start-hub-course-packs">
              {COURSE_STARTER_PACKS.map((pack) => (
                <div
                  key={pack.id}
                  class="start-hub-pack"
                  data-testid={`course-pack-${pack.id}`}
                >
                  <button
                    type="button"
                    class="start-hub-pack-main"
                    onClick={() => props.onLaunchCoursePack?.(pack)}
                  >
                    <span class="start-hub-card-head">
                      <span class="start-hub-card-name">{pack.name}</span>
                      <span class="start-hub-pack-tag">{pack.courseTag}</span>
                    </span>
                    <span class="start-hub-card-desc">{pack.summary}</span>
                  </button>
                  <button
                    type="button"
                    class="btn-quiet start-hub-pack-copy"
                    data-testid={`course-pack-copy-${pack.id}`}
                    title="Copy declarative .qutty.json template for your syllabus or GitHub Classroom repo"
                    onClick={() => copyPackTemplate(pack)}
                  >
                    {copiedPackId === pack.id
                      ? "Copied .qutty.json!"
                      : "Copy .qutty.json"}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        <footer class="start-hub-footer">
          {quickLayouts.length > 0 && (
            <div class="start-hub-footer-group">
              <span class="start-hub-footer-label">Layouts:</span>
              {quickLayouts.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  class="btn-quiet start-hub-link"
                  data-testid="start-hub-layout"
                  onClick={() => props.onOpenLayout(l.id)}
                >
                  {l.name}
                </button>
              ))}
            </div>
          )}
          <div class="start-hub-footer-group">
            <button
              type="button"
              class="btn-quiet start-hub-link"
              data-testid="start-hub-sessions"
              onClick={props.onOpenSessions}
            >
              Named Sessions <kbd>{shortcutLabel("Mod+Shift+S", platform)}</kbd>
            </button>
            {props.onOpenFirstRun && (
              <button
                type="button"
                class="btn-quiet start-hub-link"
                data-testid="start-hub-first-run"
                onClick={props.onOpenFirstRun}
              >
                Setup wizard…
              </button>
            )}
            <button
              type="button"
              class="btn-quiet start-hub-link"
              data-testid="start-hub-startup-settings"
              onClick={props.onOpenStartupSettings}
            >
              Startup preferences…
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
