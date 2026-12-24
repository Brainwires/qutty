// Built-in Hybrid Local Web Playground Tile (`app/playground-tile.tsx`):
// - Local Playground: instant 100% offline CodePen-style HTML / CSS / JS·TS·JSX workbench with
//   syntax highlighting, line numbers, zero-latency sandboxed live preview, responsive viewport
//   presets, captured Console + live JS REPL + 1-click "Fix with AI", standalone `.html` export,
//   and 1-click "Promote to Folder / Denext App".
// - LiveCodes & External: 1-click managed local LiveCodes server (`livecodes` / `npx livecodes`)
//   or instant open of MIT LiveCodes (90+ languages), self-hosted LiveCodes, or CodePen in a
//   tiled Qutty Web Browser.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import { highlightCodeHtml } from "../lib/editor/syntax.ts";
import type { PlaygroundBackend } from "../lib/playground/demo.ts";
import {
  buildPreviewSrcdoc,
  exportStandaloneHtml,
  PLAYGROUND_TEMPLATES,
  type PlaygroundConsoleEntry,
  type PlaygroundEnvInfo,
  type PlaygroundLayout,
  type PlaygroundScriptMode,
  type PlaygroundTab,
  playgroundTemplateById,
  type PlaygroundTile,
  type PlaygroundViewport,
  transpileLightTsJsx,
} from "../lib/playground/templates.ts";

export interface PlaygroundTileHooks {
  backend: PlaygroundBackend;
  pickFolder?(): Promise<string | null>;
  saveText?(name: string, content: string): Promise<string | null>;
  onOpenWebUrl(url: string): void;
  onOpenTerminal(cwd?: string, command?: string): void;
  onOpenEditor?(path: string): void;
  onAskAi?(prompt: string, cwd?: string): void;
  onChange(id: string, patch: Partial<PlaygroundTile>): void;
}

type EditorPane = "html" | "css" | "script";

const VIEWPORT_WIDTHS: Readonly<Record<PlaygroundViewport, string>> = {
  full: "100%",
  desktop: "1280px",
  tablet: "768px",
  mobile: "390px",
};

function PlaygroundCodeArea(props: {
  value: string;
  synthPath: string;
  label: string;
  onChange(v: string): void;
  onRun(): void;
}) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const hlRef = useRef<HTMLPreElement | null>(null);
  const html = useMemo(
    () => `${highlightCodeHtml(props.value, props.synthPath)}\n`,
    [props.value, props.synthPath],
  );
  const lines = Math.max(1, props.value.split("\n").length);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.shiftKey)) {
      e.preventDefault();
      props.onRun();
      return;
    }
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const pos = ta.selectionStart;
      const next = `${props.value.slice(0, pos)}  ${
        props.value.slice(ta.selectionEnd)
      }`;
      props.onChange(next);
      requestAnimationFrame(() => {
        if (taRef.current) {
          taRef.current.selectionStart = pos + 2;
          taRef.current.selectionEnd = pos + 2;
        }
      });
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      const pos = ta.selectionStart;
      const lineStart = props.value.lastIndexOf("\n", pos - 1) + 1;
      const curLine = props.value.slice(lineStart, pos);
      const m = /^(\s*)/.exec(curLine);
      const base = m ? m[1] : "";
      const extra = /[{>]\s*$/.test(curLine.trimEnd()) ? "  " : "";
      if (base || extra) {
        e.preventDefault();
        const ins = `\n${base}${extra}`;
        const next = `${props.value.slice(0, pos)}${ins}${
          props.value.slice(ta.selectionEnd)
        }`;
        props.onChange(next);
        const nextPos = pos + ins.length;
        requestAnimationFrame(() => {
          if (taRef.current) {
            taRef.current.selectionStart = nextPos;
            taRef.current.selectionEnd = nextPos;
          }
        });
      }
    }
  };

  return (
    <div class="pg-code-wrap">
      <pre class="pg-gutter" aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
      </pre>
      <div class="pg-code-stage">
        <pre
          ref={hlRef}
          class="pg-code-highlight"
          aria-hidden="true"
          // highlightCodeHtml strictly escapes all raw source text before wrapping .tok-* spans.
          dangerouslySetInnerHTML={{ __html: html }}
        />
        <textarea
          ref={taRef}
          class="pg-textarea"
          aria-label={props.label}
          spellcheck={false}
          value={props.value}
          onScroll={(e) => {
            if (hlRef.current) {
              hlRef.current.scrollLeft = e.currentTarget.scrollLeft;
              hlRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          onInput={(e) =>
            props.onChange((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={onKeyDown}
        />
      </div>
    </div>
  );
}

export function PlaygroundTileBody(props: {
  id: string;
  tile: PlaygroundTile;
  hooks: PlaygroundTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const { id, tile, hooks } = props;
  const tab: PlaygroundTab = tile.tab ?? "editor";
  const initialTpl = playgroundTemplateById(tile.templateId);

  const [templateId, setTemplateId] = useState(
    tile.templateId ?? initialTpl.id,
  );
  const [scriptMode, setScriptMode] = useState<PlaygroundScriptMode>(
    tile.scriptMode ?? initialTpl.scriptMode,
  );
  const [html, setHtml] = useState(tile.html ?? initialTpl.html);
  const [css, setCss] = useState(tile.css ?? initialTpl.css);
  const [script, setScript] = useState(tile.script ?? initialTpl.script);
  const [activePane, setActivePane] = useState<EditorPane>("html");
  const [layout, setLayout] = useState<PlaygroundLayout>(
    tile.layout ?? "split",
  );
  const [viewport, setViewport] = useState<PlaygroundViewport>(
    tile.viewport ?? "full",
  );
  const [autoRun, setAutoRun] = useState(true);
  const [runNonce, setRunNonce] = useState(1);
  const [consoleOpen, setConsoleOpen] = useState(true);
  const [logs, setLogs] = useState<readonly PlaygroundConsoleEntry[]>([]);
  const [replInput, setReplInput] = useState("");
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteDir, setPromoteDir] = useState(tile.cwd ?? "");

  const [envInfo, setEnvInfo] = useState<PlaygroundEnvInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lcPort, setLcPort] = useState(4173);
  const [extUrl, setExtUrl] = useState(
    tile.externalUrl ?? "https://livecodes.io",
  );

  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const logSeqRef = useRef(1);
  const channelId = `pg-${id}`;

  // Debounced preview snapshot so typing feels instantaneous without thrashing iframe reload.
  const [liveSnap, setLiveSnap] = useState({ html, css, script, scriptMode });
  useEffect(() => {
    if (!autoRun) return;
    const t = setTimeout(() => {
      setLiveSnap({ html, css, script, scriptMode });
    }, 240);
    return () => clearTimeout(t);
  }, [html, css, script, scriptMode, autoRun]);

  // Persist playground state cleanly to store (debounced).
  useEffect(() => {
    const t = setTimeout(() => {
      hooksRef.current.onChange(id, {
        templateId,
        scriptMode,
        html,
        css,
        script,
        viewport,
        layout,
      });
    }, 450);
    return () => clearTimeout(t);
  }, [id, templateId, scriptMode, html, css, script, viewport, layout]);

  const refreshEnv = useCallback(async () => {
    setBusy(true);
    try {
      const info = await hooksRef.current.backend.detectEnvironment();
      setEnvInfo(info);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [hooks.backend]);

  useEffect(() => {
    void refreshEnv();
  }, [refreshEnv]);

  // Listen for sandboxed iframe console/error bridge messages.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Record<string, unknown> | null;
      if (!d || d.__quttyPlayground !== channelId || d.type !== "console") {
        return;
      }
      const level = d.level === "error" || d.level === "warn" ||
          d.level === "info"
        ? d.level
        : "log";
      const text = typeof d.text === "string" ? d.text : String(d.text ?? "");
      const now = new Date();
      const time = now.toTimeString().slice(0, 8);
      setLogs((cur) => [
        ...cur.slice(-199),
        { id: logSeqRef.current++, level, text, time },
      ]);
    };
    globalThis.addEventListener("message", onMsg);
    return () => globalThis.removeEventListener("message", onMsg);
  }, [channelId]);

  const compiledJs = useMemo(
    () => transpileLightTsJsx(liveSnap.script, liveSnap.scriptMode),
    [liveSnap.script, liveSnap.scriptMode],
  );

  const srcdoc = useMemo(
    () =>
      buildPreviewSrcdoc({
        channelId,
        html: liveSnap.html,
        css: liveSnap.css,
        compiledJs,
        includeJsxRuntime: liveSnap.scriptMode === "jsx",
      }),
    [channelId, liveSnap.html, liveSnap.css, compiledJs, liveSnap.scriptMode],
  );

  const triggerRun = () => {
    setLogs([]);
    setLiveSnap({ html, css, script, scriptMode });
    setRunNonce((n) => n + 1);
  };

  const applyTemplate = (tplId: string) => {
    const tpl = playgroundTemplateById(tplId);
    setTemplateId(tpl.id);
    setScriptMode(tpl.scriptMode);
    setHtml(tpl.html);
    setCss(tpl.css);
    setScript(tpl.script);
    setLogs([]);
    setLiveSnap({
      html: tpl.html,
      css: tpl.css,
      script: tpl.script,
      scriptMode: tpl.scriptMode,
    });
    setRunNonce((n) => n + 1);
    setStatus(`Loaded template: ${tpl.name}`);
  };

  const exportHtml = async () => {
    const tpl = playgroundTemplateById(templateId);
    const out = exportStandaloneHtml({
      title: tile.title ?? tpl.name,
      html,
      css,
      compiledJs: transpileLightTsJsx(script, scriptMode),
      includeJsxRuntime: scriptMode === "jsx",
    });
    if (hooks.saveText) {
      const saved = await hooks.saveText("playground.html", out).catch(
        () => null,
      );
      if (saved) setStatus(`Exported standalone HTML: ${saved}`);
    } else {
      await globalThis.navigator?.clipboard?.writeText(out).catch(() => {});
      setStatus("Copied standalone HTML to clipboard");
    }
  };

  const promoteToFolder = async (asDenext: boolean) => {
    let dir = promoteDir.trim();
    if (!dir && hooks.pickFolder) {
      const picked = await hooks.pickFolder().catch(() => null);
      if (picked) {
        dir = picked;
        setPromoteDir(picked);
      }
    }
    if (!dir) {
      setError("Pick or enter a destination folder first.");
      return;
    }
    setError(null);
    const tpl = playgroundTemplateById(templateId);
    const res = await hooks.backend.exportFolder({
      dir,
      title: tile.title ?? tpl.name,
      html,
      css,
      script,
      scriptMode,
      asDenext,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setPromoteOpen(false);
    setStatus(
      `Exported ${res.files.join(", ")} → ${res.dir}${
        asDenext ? " (run `denext dev` to launch)" : ""
      }`,
    );
    if (asDenext) {
      hooks.onOpenTerminal(res.dir, "denext dev");
    } else if (hooks.onOpenEditor) {
      hooks.onOpenEditor(`${res.dir}/index.html`);
    }
  };

  const evalInPreview = () => {
    const code = replInput.trim();
    if (!code) return;
    const now = new Date().toTimeString().slice(0, 8);
    setLogs((cur) => [
      ...cur.slice(-199),
      { id: logSeqRef.current++, level: "log", text: `> ${code}`, time: now },
    ]);
    iframeRef.current?.contentWindow?.postMessage(
      { __quttyPlaygroundEval: channelId, code },
      "*",
    );
    setReplInput("");
  };

  const askAiFix = (errText: string) => {
    const prompt = [
      `Fix this error in my Qutty Local Playground (${scriptMode.toUpperCase()}):`,
      "",
      "Error:",
      "```",
      errText,
      "```",
      "",
      "HTML:",
      "```html",
      html,
      "```",
      "",
      "CSS:",
      "```css",
      css,
      "```",
      "",
      `Script (${scriptMode}):`,
      "```" + scriptMode,
      script,
      "```",
    ].join("\n");
    if (hooks.onAskAi) {
      hooks.onAskAi(prompt, tile.cwd);
      setStatus("Sent playground & error to Coding Agent");
    } else {
      void globalThis.navigator?.clipboard?.writeText(prompt).catch(() => {});
      setStatus("Copied error prompt to clipboard");
    }
  };

  const launchLiveCodes = async () => {
    setBusy(true);
    setError(null);
    setStatus("Starting local LiveCodes server…");
    try {
      const res = await hooks.backend.startLiveCodes({ port: lcPort });
      if (!res.ok) {
        setError(res.error);
        setStatus(null);
        return;
      }
      setStatus(`LiveCodes running at ${res.server.url}`);
      await refreshEnv();
      hooks.onOpenWebUrl(res.server.url);
    } finally {
      setBusy(false);
    }
  };

  const stopLiveCodes = async (srvId: string) => {
    await hooks.backend.stopLiveCodes(srvId);
    setStatus("Stopped local LiveCodes server");
    await refreshEnv();
  };

  const setTab = (next: PlaygroundTab) => hooks.onChange(id, { tab: next });
  const errorCount = logs.filter((l) => l.level === "error").length;
  const scriptTabLabel = scriptMode === "ts"
    ? "main.ts"
    : scriptMode === "jsx"
    ? "main.jsx"
    : "main.js";

  return (
    <div class="pg-tile" data-testid="playground-tile">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="pg-bar">
          <div class="jup-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "editor"}
              class={`jup-tab${tab === "editor" ? " is-active" : ""}`}
              data-testid="pg-tab-editor"
              onClick={() => setTab("editor")}
            >
              Local Playground
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "livecodes"}
              class={`jup-tab${tab === "livecodes" ? " is-active" : ""}`}
              data-testid="pg-tab-livecodes"
              onClick={() => setTab("livecodes")}
            >
              LiveCodes &amp; External ({envInfo?.servers.length ?? 0})
            </button>
          </div>

          <div class="jup-bar-right">
            {tab === "editor" && (
              <>
                <select
                  class="jup-select"
                  data-testid="pg-template-select"
                  aria-label="Playground template"
                  value={templateId}
                  onChange={(e) =>
                    applyTemplate((e.currentTarget as HTMLSelectElement).value)}
                >
                  {PLAYGROUND_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.category})
                    </option>
                  ))}
                </select>
                <select
                  class="jup-select"
                  data-testid="pg-mode-select"
                  aria-label="Script language"
                  value={scriptMode}
                  onChange={(e) =>
                    setScriptMode(
                      (e.currentTarget as HTMLSelectElement)
                        .value as PlaygroundScriptMode,
                    )}
                >
                  <option value="js">JS</option>
                  <option value="ts">TypeScript</option>
                  <option value="jsx">JSX (Offline)</option>
                </select>
                <button
                  type="button"
                  class="btn-quiet jup-btn-accent"
                  data-testid="pg-run"
                  title="Reload preview (⌘/Ctrl+Enter)"
                  onClick={triggerRun}
                >
                  ▶ Run
                </button>
              </>
            )}
          </div>
        </div>
      </TileToolbarPortal>

      {error && (
        <div class="jup-banner is-error" role="alert" data-testid="pg-error">
          {error}
        </div>
      )}
      {status && !error && (
        <div class="jup-banner" data-testid="pg-status">
          {status}
        </div>
      )}

      {tab === "editor" && (
        <div class="pg-main" data-testid="pg-editor-view">
          <div class="pg-toolbar">
            <label class="pg-check">
              <input
                type="checkbox"
                checked={autoRun}
                onChange={(e) =>
                  setAutoRun((e.currentTarget as HTMLInputElement).checked)}
              />
              Auto-run
            </label>
            <div class="pg-seg" role="group" aria-label="Layout">
              {(["split", "stack", "preview"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  class={`jup-act-btn${layout === m ? " is-run" : ""}`}
                  onClick={() => setLayout(m)}
                >
                  {m === "split"
                    ? "Split"
                    : m === "stack"
                    ? "Stack"
                    : "Preview"}
                </button>
              ))}
            </div>
            <div class="pg-seg" role="group" aria-label="Preview viewport">
              {(["full", "desktop", "tablet", "mobile"] as const).map((vp) => (
                <button
                  key={vp}
                  type="button"
                  class={`jup-act-btn${viewport === vp ? " is-run" : ""}`}
                  data-testid={`pg-vp-${vp}`}
                  onClick={() => setViewport(vp)}
                >
                  {vp === "full"
                    ? "Full"
                    : vp === "desktop"
                    ? "1280"
                    : vp === "tablet"
                    ? "768"
                    : "390"}
                </button>
              ))}
            </div>
            <button
              type="button"
              class={`btn-quiet${consoleOpen ? " jup-btn-accent" : ""}`}
              data-testid="pg-toggle-console"
              onClick={() => setConsoleOpen((v) => !v)}
            >
              Console ({logs.length}
              {errorCount > 0 ? ` · ${errorCount}!` : ""})
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="pg-export-html"
              onClick={() => void exportHtml()}
            >
              Export .html
            </button>
            <button
              type="button"
              class={`btn-quiet${promoteOpen ? " jup-btn-accent" : ""}`}
              data-testid="pg-promote-toggle"
              onClick={() => setPromoteOpen((v) => !v)}
            >
              Promote to Project…
            </button>
            <button
              type="button"
              class="btn-quiet"
              onClick={() => applyTemplate(templateId)}
            >
              Reset
            </button>
          </div>

          {promoteOpen && (
            <div class="pg-promote-bar" data-testid="pg-promote-bar">
              <input
                type="text"
                class="jup-input"
                placeholder="/path/to/new-project-folder"
                value={promoteDir}
                onInput={(e) =>
                  setPromoteDir((e.currentTarget as HTMLInputElement).value)}
              />
              {hooks.pickFolder && (
                <button
                  type="button"
                  class="btn-quiet"
                  onClick={async () => {
                    const p = await hooks.pickFolder!().catch(() => null);
                    if (p) {
                      setPromoteDir(p);
                    }
                  }}
                >
                  Browse…
                </button>
              )}
              <button
                type="button"
                class="btn-quiet"
                data-testid="pg-promote-static"
                onClick={() =>
                  void promoteToFolder(false)}
              >
                Save Static Files
              </button>
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="pg-promote-denext"
                onClick={() =>
                  void promoteToFolder(true)}
              >
                Promote to Denext App
              </button>
            </div>
          )}

          <div class={`pg-workspace is-${layout}`}>
            {layout !== "preview" && (
              <div class="pg-editors">
                <div class="pg-pane-tabs" role="tablist">
                  {(
                    [
                      ["html", "index.html"],
                      ["css", "styles.css"],
                      ["script", scriptTabLabel],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={activePane === key}
                      class={`pg-pane-tab${
                        activePane === key ? " is-active" : ""
                      }`}
                      data-testid={`pg-file-${key}`}
                      onClick={() => setActivePane(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div class="pg-editor-body">
                  {activePane === "html" && (
                    <PlaygroundCodeArea
                      value={html}
                      synthPath="index.html"
                      label="HTML editor"
                      onChange={setHtml}
                      onRun={triggerRun}
                    />
                  )}
                  {activePane === "css" && (
                    <PlaygroundCodeArea
                      value={css}
                      synthPath="styles.css"
                      label="CSS editor"
                      onChange={setCss}
                      onRun={triggerRun}
                    />
                  )}
                  {activePane === "script" && (
                    <PlaygroundCodeArea
                      value={script}
                      synthPath={scriptTabLabel}
                      label="Script editor"
                      onChange={setScript}
                      onRun={triggerRun}
                    />
                  )}
                </div>
              </div>
            )}

            <div class="pg-preview-col">
              <div class="pg-preview-stage">
                <iframe
                  key={runNonce}
                  ref={iframeRef}
                  class="pg-iframe"
                  data-testid="pg-preview-iframe"
                  title="Local Playground Preview"
                  sandbox="allow-scripts allow-modals allow-downloads"
                  style={{ width: VIEWPORT_WIDTHS[viewport] }}
                  srcDoc={srcdoc}
                />
              </div>

              {consoleOpen && (
                <div class="pg-console" data-testid="pg-console">
                  <div class="pg-console-head">
                    <span>
                      Console ({logs.length})
                      {errorCount > 0 && (
                        <strong class="pg-err-badge">
                          · {errorCount} error(s)
                        </strong>
                      )}
                    </span>
                    <button
                      type="button"
                      class="jup-act-btn"
                      onClick={() => setLogs([])}
                    >
                      Clear
                    </button>
                  </div>
                  <div class="pg-console-logs">
                    {logs.length === 0
                      ? (
                        <span class="pg-console-empty">
                          console.log() output &amp; runtime errors appear here.
                        </span>
                      )
                      : logs.map((entry) => (
                        <div
                          key={entry.id}
                          class={`pg-log-row is-${entry.level}`}
                          data-testid="pg-log-row"
                        >
                          <span class="pg-log-time">{entry.time}</span>
                          <pre class="pg-log-text">{entry.text}</pre>
                          {entry.level === "error" && (
                            <button
                              type="button"
                              class="jup-act-btn is-danger"
                              onClick={() => askAiFix(entry.text)}
                            >
                              Fix with AI
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                  <div class="pg-repl">
                    <span class="pg-repl-prompt">&gt;</span>
                    <input
                      type="text"
                      class="pg-repl-input"
                      data-testid="pg-repl-input"
                      placeholder="Evaluate JS in preview (Enter)…"
                      value={replInput}
                      onInput={(e) =>
                        setReplInput(
                          (e.currentTarget as HTMLInputElement).value,
                        )}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          evalInPreview();
                        }
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "livecodes" && (
        <div class="jup-panel" data-testid="pg-livecodes-view">
          <section class="jup-card">
            <h3>Managed Local LiveCodes Server (MIT · 90+ Languages)</h3>
            <p class="jup-hint">
              Runs open-source <strong>LiveCodes</strong> locally (via{" "}
              <code>livecodes</code> or{" "}
              <code>npx -y livecodes</code>) for full client-side React, Vue,
              Svelte, Python, Rust, Go, SQL &amp; diagram playgrounds — opened
              right inside a Qutty Web Tile without bloating Qutty's installer.
            </p>
            <div class="jup-inline-row">
              <label class="jup-inline-label">
                Port
                <input
                  type="number"
                  class="jup-input jup-port-input"
                  min={1024}
                  max={65535}
                  value={String(lcPort)}
                  onInput={(e) =>
                    setLcPort(
                      Number((e.currentTarget as HTMLInputElement).value) ||
                        4173,
                    )}
                />
              </label>
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="pg-launch-livecodes"
                disabled={busy}
                onClick={() =>
                  void launchLiveCodes()}
              >
                Launch Local LiveCodes in Web Tile
              </button>
              <button
                type="button"
                class="btn-quiet"
                onClick={() =>
                  hooks.onOpenTerminal(tile.cwd, "npm install -g livecodes")}
              >
                + Install LiveCodes CLI
              </button>
            </div>
            <div class="jup-meta-row">
              <span>
                livecodes: <code>{envInfo?.livecodesBin ?? "via npx"}</code>
              </span>
              <span>
                node: <code>{envInfo?.nodeBin ?? "not found"}</code>
              </span>
              <span>
                denext: <code>{envInfo?.denextBin ?? "not found"}</code>
              </span>
              <span>
                deno: <code>{envInfo?.denoBin ?? "not found"}</code>
              </span>
            </div>
          </section>

          <section class="jup-card">
            <h3>Running Local LiveCodes ({envInfo?.servers.length ?? 0})</h3>
            {(!envInfo || envInfo.servers.length === 0)
              ? (
                <p class="jup-hint">
                  No local LiveCodes servers running yet. Launch one above or
                  open an external playground below.
                </p>
              )
              : (
                <ul class="jup-server-list">
                  {envInfo.servers.map((s) => (
                    <li class="jup-server-row" key={s.id}>
                      <div class="jup-server-info">
                        <strong>:{s.port}</strong>
                        <span class="jup-server-dir">{s.url}</span>
                      </div>
                      <div class="jup-inline-row">
                        <button
                          type="button"
                          class="btn-quiet jup-btn-accent"
                          onClick={() =>
                            hooks.onOpenWebUrl(s.url)}
                        >
                          Open in Web Tile
                        </button>
                        <button
                          type="button"
                          class="btn-quiet"
                          onClick={() =>
                            void stopLiveCodes(s.id)}
                        >
                          Stop
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </section>

          <section class="jup-card">
            <h3>Open External / Self-Hosted Playground in Web Tile</h3>
            <p class="jup-hint">
              Jump straight into MIT LiveCodes, your school's self-hosted
              playground, or CodePen inside a tiled Qutty browser beside your
              terminal.
            </p>
            <div class="jup-inline-row">
              <button
                type="button"
                class="btn-quiet jup-btn-accent"
                data-testid="pg-open-livecodes-io"
                onClick={() => hooks.onOpenWebUrl("https://livecodes.io")}
              >
                Open LiveCodes.io (MIT)
              </button>
              <button
                type="button"
                class="btn-quiet"
                onClick={() => hooks.onOpenWebUrl("https://codepen.io/pen/")}
              >
                Open CodePen
              </button>
              <button
                type="button"
                class="btn-quiet"
                onClick={() =>
                  hooks.onOpenWebUrl("https://stackblitz.com/fork/js")}
              >
                Open StackBlitz
              </button>
            </div>
            <div class="jup-inline-row">
              <input
                type="url"
                class="jup-input"
                data-testid="pg-ext-url"
                placeholder="https://playground.your-university.edu"
                value={extUrl}
                onInput={(e) =>
                  setExtUrl((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-quiet"
                disabled={!/^https?:\/\//i.test(extUrl.trim())}
                onClick={() => {
                  const u = extUrl.trim();
                  hooks.onChange(id, { externalUrl: u });
                  hooks.onOpenWebUrl(u);
                }}
              >
                Open URL in Web Tile
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
