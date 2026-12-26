// Browser Design Mode Popover: displays a picked element's cropped preview, selector, geometry,
// and key computed styles, lets the user add a change note, pick a target Coding Agent (or
// Terminal fallback) tile, and either Send to Agent or Copy Context.
//
// Registers as an HTML overlay (`useHtmlOverlay`) so a native web view swaps to its snapshot
// underneath while the popover is open.

import { useEffect, useMemo, useRef, useState } from "denext";
import { createPortal } from "denext/client";
import {
  type DesignElementCapture,
  formatDesignModePrompt,
  formatElementBadge,
  selectDefaultDesignModeTarget,
} from "../lib/web/design-mode.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import { WebIcon } from "./web-icons.tsx";
import type { WebTileView } from "./web-tile.tsx";

const KEY_STYLE_PRIORITY = [
  "display",
  "fontSize",
  "fontWeight",
  "color",
  "backgroundColor",
  "padding",
  "margin",
  "borderRadius",
  "gap",
] as const;

export interface DesignModePopoverProps {
  view: WebTileView;
  capture: DesignElementCapture;
}

export function DesignModePopover(props: DesignModePopoverProps) {
  useHtmlOverlay();
  const { view, capture } = props;
  const targets = view.designModeTargets;
  const mru = view.designModeMru;

  const defaultTargetId = useMemo(
    () => selectDefaultDesignModeTarget(targets, mru),
    [targets, mru],
  );
  const [targetId, setTargetId] = useState<string>(defaultTargetId ?? "");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [notice, setNotice] = useState("");
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Keep selected target valid if workspace tiles open/close while the popover is open.
  useEffect(() => {
    if (targetId && targets.some((t) => t.id === targetId)) return;
    setTargetId(defaultTargetId ?? "");
  }, [targetId, targets, defaultTargetId]);

  // Auto-focus the change note input on open.
  useEffect(() => {
    noteRef.current?.focus();
  }, []);

  // Compute compact style preview entries (prioritized key layout/typography properties first).
  const keyStyles = useMemo(() => {
    const picked: Array<[string, string]> = [];
    const seen = new Set<string>();
    for (const key of KEY_STYLE_PRIORITY) {
      const val = capture.styles[key];
      if (val) {
        picked.push([key, val]);
        seen.add(key);
      }
      if (picked.length >= 6) break;
    }
    if (picked.length < 6) {
      for (const [key, val] of Object.entries(capture.styles)) {
        if (seen.has(key) || !val) continue;
        picked.push([key, val]);
        if (picked.length >= 6) break;
      }
    }
    return picked;
  }, [capture.styles]);

  const allStyles = useMemo(
    () => Object.entries(capture.styles),
    [capture.styles],
  );

  const selectedTarget = targets.find((t) => t.id === targetId) ?? null;

  const handleCopyContext = () => {
    const prompt = formatDesignModePrompt(capture, note);
    view.copy(prompt);
    setCopied(true);
    setNotice("Copied element context to clipboard.");
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSendToAgent = () => {
    if (!selectedTarget || !view.sendDesignModeToTile) {
      setNotice("No Coding Agent or Terminal tile open — use Copy Context.");
      return;
    }
    const prompt = formatDesignModePrompt(capture, note);
    const ok = view.sendDesignModeToTile(
      selectedTarget.id,
      prompt,
      capture.croppedDataUrl,
    );
    if (ok) {
      view.cancelDesignMode();
    } else {
      setNotice("Could not deliver to target tile — use Copy Context instead.");
    }
  };

  // Position cleanly over the source web tile (or centered in viewport as fallback).
  const panelStyle = useMemo(() => {
    const host = view.hostRef.current;
    const vw = typeof globalThis.innerWidth === "number"
      ? globalThis.innerWidth
      : 1200;
    const vh = typeof globalThis.innerHeight === "number"
      ? globalThis.innerHeight
      : 800;
    const panelW = Math.min(440, vw - 24);
    if (!host) {
      return {
        left: `${Math.max(12, Math.round((vw - panelW) / 2))}px`,
        top: `${Math.max(48, Math.round(vh * 0.14))}px`,
        width: `${panelW}px`,
      };
    }
    const r = host.getBoundingClientRect();
    const cx = r.left + r.width / 2 - panelW / 2;
    const left = Math.max(12, Math.min(vw - panelW - 12, Math.round(cx)));
    const top = Math.max(
      48,
      Math.min(vh - 380, Math.round(r.top + Math.min(48, r.height * 0.08))),
    );
    return { left: `${left}px`, top: `${top}px`, width: `${panelW}px` };
  }, [view.hostRef]);

  const badge = formatElementBadge(capture);
  const dims = `${Math.round(capture.rect.width)} × ${
    Math.round(capture.rect.height)
  } px`;

  const popover = (
    <div
      class="design-mode-backdrop"
      data-testid="design-mode-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          view.cancelDesignMode();
          view.focusPage();
        }
      }}
    >
      <div
        ref={panelRef}
        class="design-mode-popover"
        role="dialog"
        aria-label="Design Mode element inspector"
        data-testid="design-mode-popover"
        style={panelStyle}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            view.cancelDesignMode();
            view.focusPage();
          } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            handleSendToAgent();
          }
        }}
      >
        <div class="design-mode-head">
          <div class="design-mode-title">
            <WebIcon name="design" size={13} />
            <span class="design-mode-badge" title={badge}>
              &lt;{badge}&gt;
            </span>
            <span class="design-mode-dims" data-testid="design-mode-dims">
              {dims}
            </span>
          </div>
          <div class="design-mode-head-actions">
            <button
              type="button"
              class="web-bar-btn"
              data-testid="design-mode-repick"
              title="Pick another element on this page"
              onClick={view.repickDesignMode}
            >
              Pick another
            </button>
            <button
              type="button"
              class="web-btn"
              data-testid="design-mode-close"
              aria-label="Close Design Mode"
              title="Close (Esc)"
              onClick={() => {
                view.cancelDesignMode();
                view.focusPage();
              }}
            >
              <WebIcon name="close" size={12} />
            </button>
          </div>
        </div>

        <div class="design-mode-body">
          {capture.croppedDataUrl && (
            <div class="design-mode-preview" data-testid="design-mode-preview">
              <img
                class="design-mode-preview-img"
                src={capture.croppedDataUrl}
                alt={`Preview of ${badge}`}
              />
            </div>
          )}

          <div
            class="design-mode-selector"
            data-testid="design-mode-selector"
            title={capture.selector}
          >
            <code>{capture.selector}</code>
          </div>

          {keyStyles.length > 0 && (
            <div class="design-mode-styles" data-testid="design-mode-styles">
              {keyStyles.map(([k, v]) => (
                <span
                  class="design-mode-style-chip"
                  key={k}
                  title={`${k}: ${v}`}
                >
                  <span class="design-mode-style-k">
                    {k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}
                  </span>
                  <span class="design-mode-style-v">{v}</span>
                </span>
              ))}
            </div>
          )}

          {(allStyles.length > keyStyles.length || capture.outerHtml) && (
            <div class="design-mode-details">
              <button
                type="button"
                class="design-mode-details-toggle"
                data-testid="design-mode-details-toggle"
                aria-expanded={showDetails}
                onClick={() => setShowDetails((v) => !v)}
              >
                {showDetails
                  ? "Hide HTML & all styles"
                  : `Inspect HTML & all ${allStyles.length} styles`}
              </button>
              {showDetails && (
                <div class="design-mode-details-box">
                  {allStyles.length > 0 && (
                    <pre class="design-mode-code">
                      {allStyles
                        .map(([k, v]) =>
                          `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}: ${v};`
                        )
                        .join("\n")}
                    </pre>
                  )}
                  {capture.outerHtml && (
                    <pre class="design-mode-code">{capture.outerHtml}</pre>
                  )}
                </div>
              )}
            </div>
          )}

          <label class="design-mode-field">
            <span>What should change?</span>
            <textarea
              ref={noteRef}
              class="design-mode-note"
              data-testid="design-mode-note"
              rows={3}
              placeholder="e.g. Increase padding to 16px, align icon with label, use muted border…"
              value={note}
              onInput={(e) => {
                setNote((e.target as HTMLTextAreaElement).value);
                if (notice) setNotice("");
              }}
            />
          </label>

          <label class="design-mode-field design-mode-target-row">
            <span>Target tile</span>
            {targets.length > 0
              ? (
                <select
                  class="design-mode-select"
                  data-testid="design-mode-target"
                  value={targetId}
                  onChange={(e) =>
                    setTargetId((e.target as HTMLSelectElement).value)}
                >
                  {targets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.kind === "agent" ? "Coding" : "Terminal"} · {t.label}
                    </option>
                  ))}
                </select>
              )
              : (
                <span
                  class="design-mode-empty-target"
                  data-testid="design-mode-no-target"
                >
                  No Coding Agent or Terminal tile open
                </span>
              )}
          </label>

          {notice && (
            <div class="design-mode-notice" data-testid="design-mode-notice">
              {notice}
            </div>
          )}
        </div>

        <div class="design-mode-footer">
          <button
            type="button"
            class="btn-quiet"
            data-testid="design-mode-copy"
            onClick={handleCopyContext}
          >
            {copied ? "Copied!" : "Copy Context"}
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="design-mode-send"
            disabled={!selectedTarget || !view.sendDesignModeToTile}
            title={selectedTarget
              ? `Send element context${
                capture.croppedDataUrl && selectedTarget.kind === "agent"
                  ? " & cropped screenshot"
                  : ""
              } to ${selectedTarget.label} (⌘↵)`
              : "Open a Coding Agent or Terminal tile first"}
            onClick={handleSendToAgent}
          >
            {selectedTarget?.kind === "terminal"
              ? "Send to Terminal"
              : "Send to Agent"}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(popover, document.body)
    : popover;
}
